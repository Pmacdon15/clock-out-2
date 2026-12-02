-- schema.sql
CREATE TABLE IF NOT EXISTS time_entries (
    id SERIAL PRIMARY KEY,
    user_id VARCHAR(255) NOT NULL,
    org_id VARCHAR(255) NOT NULL,
    clock_in TIMESTAMP WITH TIME ZONE NOT NULL,
    clock_out TIMESTAMP WITH TIME ZONE,
    skip_lunch BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS settings (
    org_id TEXT PRIMARY KEY,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS reporting_settings (
    org_id TEXT PRIMARY KEY REFERENCES settings(org_id) ON DELETE CASCADE,
    report_frequency TEXT NOT NULL DEFAULT 'weekly',
    report_day TEXT, -- e.g., 'Monday', 'Tuesday'
    report_interval INTEGER DEFAULT 1, -- 1 for weekly, 2 for bi-weekly
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS break_settings (
    org_id TEXT PRIMARY KEY REFERENCES settings(org_id) ON DELETE CASCADE,
    dock_lunch BOOLEAN NOT NULL DEFAULT FALSE,
    lunch_duration_minutes INTEGER NOT NULL DEFAULT 30,
    lunch_min_shift_hours DOUBLE PRECISION NOT NULL DEFAULT 5,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
-- Longest each kind of break may run, in minutes. NULL = no limit. A break
-- that reaches its limit is closed at break_start + limit (the member is put
-- back on the clock automatically).
ALTER TABLE break_settings ADD COLUMN IF NOT EXISTS max_meal_break_minutes INTEGER;
ALTER TABLE break_settings ADD COLUMN IF NOT EXISTS max_unpaid_rest_break_minutes INTEGER;
ALTER TABLE break_settings ADD COLUMN IF NOT EXISTS max_paid_break_minutes INTEGER;
-- Whether lunch (the meal period) is paid. When TRUE the clock offers a paid
-- meal period ('paid_meal') instead of an unpaid one and lunch is never docked.
ALTER TABLE break_settings ADD COLUMN IF NOT EXISTS paid_lunch BOOLEAN NOT NULL DEFAULT FALSE;
-- How many paid / unpaid breaks a member may start in one shift. NULL = no
-- limit. A meal period counts toward whichever kind lunch is (paid_lunch).
ALTER TABLE break_settings ADD COLUMN IF NOT EXISTS max_paid_breaks_per_shift INTEGER;
ALTER TABLE break_settings ADD COLUMN IF NOT EXISTS max_unpaid_breaks_per_shift INTEGER;

-- Overtime thresholds in hours. NULL turns that threshold off. Daily
-- overtime is hours past the daily threshold on one day; weekly overtime is
-- the remaining hours past the weekly threshold in a Monday-Sunday week.
CREATE TABLE IF NOT EXISTS overtime_settings (
    org_id TEXT PRIMARY KEY REFERENCES settings(org_id) ON DELETE CASCADE,
    daily_threshold_hours DOUBLE PRECISION,
    weekly_threshold_hours DOUBLE PRECISION,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
-- Banked overtime (time in lieu). When bank_overtime is on, the first
-- bank_after_overtime_hours overtime hours each week are paid and the rest
-- are banked instead of paid. NULL/0 banks every overtime hour.
ALTER TABLE overtime_settings ADD COLUMN IF NOT EXISTS bank_overtime BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE overtime_settings ADD COLUMN IF NOT EXISTS bank_after_overtime_hours DOUBLE PRECISION;

-- Each member's hourly rate and overtime multiplier, for estimated gross
-- pay: regular hours x rate + overtime hours x rate x multiplier. No row
-- means no rate (pay isn't estimated for that member).
CREATE TABLE IF NOT EXISTS member_pay_rates (
    org_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    hourly_rate DOUBLE PRECISION NOT NULL,
    overtime_multiplier DOUBLE PRECISION NOT NULL DEFAULT 1.5,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    PRIMARY KEY (org_id, user_id)
);

CREATE TABLE IF NOT EXISTS location_settings (
    org_id TEXT PRIMARY KEY REFERENCES settings(org_id) ON DELETE CASCADE,
    -- 'off' | 'optional' | 'required'
    capture_mode TEXT NOT NULL DEFAULT 'off',
    restrict_clock_in BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sites (
    id SERIAL PRIMARY KEY,
    org_id TEXT NOT NULL REFERENCES settings(org_id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    latitude DOUBLE PRECISION NOT NULL,
    longitude DOUBLE PRECISION NOT NULL,
    radius_meters DOUBLE PRECISION NOT NULL DEFAULT 150,
    address TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
ALTER TABLE sites ADD COLUMN IF NOT EXISTS address TEXT;
-- Push members "You've arrived at <site>. Clock in?" when they enter a site.
ALTER TABLE location_settings ADD COLUMN IF NOT EXISTS arrival_prompts BOOLEAN NOT NULL DEFAULT FALSE;

-- Where a punch happened, captured only when the org turns location on.
-- `*_site_name` is a snapshot of the matched site's name at punch time, so
-- renaming or removing a site never rewrites history.
ALTER TABLE time_entries ADD COLUMN IF NOT EXISTS skip_lunch BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE time_entries ADD COLUMN IF NOT EXISTS clock_in_latitude DOUBLE PRECISION;
ALTER TABLE time_entries ADD COLUMN IF NOT EXISTS clock_in_longitude DOUBLE PRECISION;
ALTER TABLE time_entries ADD COLUMN IF NOT EXISTS clock_in_accuracy_m DOUBLE PRECISION;
ALTER TABLE time_entries ADD COLUMN IF NOT EXISTS clock_in_site_name TEXT;
ALTER TABLE time_entries ADD COLUMN IF NOT EXISTS clock_in_address TEXT;
ALTER TABLE time_entries ADD COLUMN IF NOT EXISTS clock_out_latitude DOUBLE PRECISION;
ALTER TABLE time_entries ADD COLUMN IF NOT EXISTS clock_out_longitude DOUBLE PRECISION;
ALTER TABLE time_entries ADD COLUMN IF NOT EXISTS clock_out_accuracy_m DOUBLE PRECISION;
ALTER TABLE time_entries ADD COLUMN IF NOT EXISTS clock_out_site_name TEXT;
ALTER TABLE time_entries ADD COLUMN IF NOT EXISTS clock_out_address TEXT;

CREATE INDEX idx_time_entries_user_org ON time_entries (user_id, org_id);
-- Org-wide reads by date range (an admin's Hours and the Jobs page, which
-- reads every selected organization's entries for the chosen range).
CREATE INDEX IF NOT EXISTS idx_time_entries_org_clock_in ON time_entries (org_id, clock_in);
-- Open shifts per org: the admin live dashboard reads every shift still on
-- the clock (however old) on each refresh.
CREATE INDEX IF NOT EXISTS idx_time_entries_org_open
    ON time_entries (org_id, clock_in)
    WHERE clock_out IS NULL;

-- Break / meal-period records for a single shift. `break_type` distinguishes
-- paid breaks (recorded only) from unpaid ones (subtracted from worked hours);
-- 'unpaid_meal' is the jurisdictional meal period.
CREATE TABLE IF NOT EXISTS time_entry_breaks (
    id SERIAL PRIMARY KEY,
    time_entry_id INTEGER NOT NULL REFERENCES time_entries(id) ON DELETE CASCADE,
    break_type TEXT NOT NULL DEFAULT 'unpaid_meal'
        CHECK (break_type IN ('unpaid_meal', 'paid_meal', 'unpaid_rest', 'paid_rest')),
    break_start TIMESTAMP WITH TIME ZONE NOT NULL,
    -- NULL while the break is still running.
    break_end TIMESTAMP WITH TIME ZONE,
    CHECK (break_end IS NULL OR break_end > break_start),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_time_entry_breaks_entry
    ON time_entry_breaks (time_entry_id, break_start);

-- At most one running break per entry.
CREATE UNIQUE INDEX IF NOT EXISTS idx_time_entry_breaks_one_open
    ON time_entry_breaks (time_entry_id)
    WHERE break_end IS NULL;
CREATE INDEX IF NOT EXISTS idx_sites_org ON sites (org_id);

-- Shift alerts: per-org rules for "forgot to clock out" / "forgot to end
-- break" reminders and automatic clock-out. Every rule is off by default.
CREATE TABLE IF NOT EXISTS alert_settings (
    org_id TEXT PRIMARY KEY REFERENCES settings(org_id) ON DELETE CASCADE,
    forgot_clock_out_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    forgot_clock_out_hours DOUBLE PRECISION NOT NULL DEFAULT 10,
    auto_clock_out_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    auto_clock_out_hours DOUBLE PRECISION NOT NULL DEFAULT 16,
    -- Clock members in / out at their scheduled shift's start / end.
    auto_clock_in_scheduled BOOLEAN NOT NULL DEFAULT FALSE,
    auto_clock_out_scheduled BOOLEAN NOT NULL DEFAULT FALSE,
    break_reminder_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    break_reminder_minutes INTEGER NOT NULL DEFAULT 45,
    notify_admins BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- How each person wants alerts delivered (email, push or both), per topic.
CREATE TABLE IF NOT EXISTS notification_preferences (
    user_id TEXT PRIMARY KEY,
    email_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    push_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    shift_alerts BOOLEAN NOT NULL DEFAULT TRUE,
    auto_clock_alerts BOOLEAN NOT NULL DEFAULT TRUE,
    break_alerts BOOLEAN NOT NULL DEFAULT TRUE,
    admin_alerts BOOLEAN NOT NULL DEFAULT TRUE,
    schedule_alerts BOOLEAN NOT NULL DEFAULT TRUE,
    timezone TEXT,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- One row per browser/device that turned on Web Push.
CREATE TABLE IF NOT EXISTS push_subscriptions (
    id SERIAL PRIMARY KEY,
    user_id TEXT NOT NULL,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    user_agent TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions (user_id);

-- Firebase Cloud Messaging registration tokens, one per app install. The
-- endpoint is the browser push subscription the token wraps, so turning a
-- device off (or replacing a legacy Web Push row above) can find it.
CREATE TABLE IF NOT EXISTS fcm_tokens (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    endpoint TEXT,
    user_agent TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    last_seen_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_fcm_tokens_user ON fcm_tokens (user_id);
CREATE INDEX IF NOT EXISTS idx_fcm_tokens_endpoint ON fcm_tokens (endpoint);

-- One delayed QStash message per job (e.g. 'shift-alerts:<org id>' or
-- 'upcoming:<scheduled shift id>'), so it can be cancelled or moved when the
-- shift, break or rule behind it changes.
CREATE TABLE IF NOT EXISTS alert_jobs (
    job_key TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    run_at TIMESTAMP WITH TIME ZONE NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Every alert sent, keyed e.g. 'forgot:<entry id>' or 'break:<break id>', so
-- each alert goes out once however often it is checked.
CREATE TABLE IF NOT EXISTS sent_alerts (
    alert_key TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    sent_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Shifts an admin publishes for a member. Compared with time_entries to flag
-- late arrivals and no-shows; nothing here changes worked hours.
CREATE TABLE IF NOT EXISTS scheduled_shifts (
    id SERIAL PRIMARY KEY,
    org_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    shift_start TIMESTAMP WITH TIME ZONE NOT NULL,
    shift_end TIMESTAMP WITH TIME ZONE NOT NULL,
    note TEXT,
    created_by TEXT NOT NULL,
    CHECK (shift_end > shift_start),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_scheduled_shifts_org_start
    ON scheduled_shifts (org_id, shift_start);
-- Where the shift is. `site_id` is the saved site it was picked from (if
-- any); `location` / `location_address` snapshot that site's name and address
-- (or hold a location typed in), so renaming or removing a site never
-- rewrites the schedule.
ALTER TABLE scheduled_shifts ADD COLUMN IF NOT EXISTS site_id INTEGER;
ALTER TABLE scheduled_shifts ADD COLUMN IF NOT EXISTS location TEXT;
ALTER TABLE scheduled_shifts ADD COLUMN IF NOT EXISTS location_address TEXT;
-- The repeating shift (shift_series) a shift was made from, if any.
ALTER TABLE scheduled_shifts ADD COLUMN IF NOT EXISTS series_id INTEGER;

-- A shift that repeats every week until an admin stops it. The daily cron
-- (/api/cron/shift-alerts) makes its coming weeks into scheduled_shifts, about
-- five weeks ahead. Later weeks keep the first shift's local times in
-- `timezone` (editing the newest week restarts the rule from it); `next_index` is the week it makes next (week 0 is the first
-- shift), so a week that was skipped or removed is never made again. Also
-- created on first use by the app (ensureShiftSeriesTable in src/lib/db.ts).
CREATE TABLE IF NOT EXISTS shift_series (
    id SERIAL PRIMARY KEY,
    org_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    first_start TIMESTAMP WITH TIME ZONE NOT NULL,
    first_end TIMESTAMP WITH TIME ZONE NOT NULL,
    timezone TEXT NOT NULL,
    note TEXT,
    site_id INTEGER,
    location TEXT,
    location_address TEXT,
    next_index INTEGER NOT NULL DEFAULT 1,
    created_by TEXT NOT NULL,
    ended_at TIMESTAMP WITH TIME ZONE,
    CHECK (first_end > first_start),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_shift_series_active
    ON shift_series (org_id) WHERE ended_at IS NULL;

-- Paid time off requested by members and approved by admins. Dates are
-- whole calendar days (inclusive). Approved time off is shown alongside
-- worked hours; it never creates or changes time_entries.
CREATE TABLE IF NOT EXISTS time_off_requests (
    id SERIAL PRIMARY KEY,
    org_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    request_type TEXT NOT NULL CHECK (request_type IN ('vacation', 'sick', 'unpaid')),
    start_date DATE NOT NULL,
    end_date DATE NOT NULL,
    hours_per_day DOUBLE PRECISION NOT NULL DEFAULT 8,
    note TEXT,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'approved', 'denied', 'cancelled')),
    reviewed_by TEXT,
    reviewed_at TIMESTAMP WITH TIME ZONE,
    CHECK (end_date >= start_date),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_time_off_requests_org_dates
    ON time_off_requests (org_id, end_date);
-- Set on requests imported from a calendar event (e.g. "google-calendar:<id>")
-- so importing the same event again finds the request instead of duplicating it.
ALTER TABLE time_off_requests ADD COLUMN IF NOT EXISTS external_ref TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_time_off_requests_external_ref
    ON time_off_requests (org_id, user_id, external_ref)
    WHERE external_ref IS NOT NULL;

-- PTO (vacation) days each member gets per calendar year. No row = no limit.
CREATE TABLE IF NOT EXISTS time_off_allowances (
    org_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    pto_days DOUBLE PRECISION NOT NULL CHECK (pto_days >= 0),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    PRIMARY KEY (org_id, user_id)
);

-- Optional CPP/QPP and EI deduction estimates, per org. Province decides the
-- rates: QC uses QPP and Quebec EI, everything else federal CPP and EI.
CREATE TABLE IF NOT EXISTS payroll_settings (
    org_id TEXT PRIMARY KEY REFERENCES settings(org_id) ON DELETE CASCADE,
    deductions_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    province TEXT NOT NULL DEFAULT 'SK',
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- CRA T4127 figures for one jurisdiction ('CA' or 'QC'), effective from a
-- yyyy-MM-dd date. Filled by /api/cron/payroll-rates; 2026 is seeded in code.
CREATE TABLE IF NOT EXISTS payroll_rates (
    jurisdiction TEXT NOT NULL,
    effective_from TEXT NOT NULL,
    rates JSONB NOT NULL,
    source TEXT,
    fetched_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    PRIMARY KEY (jurisdiction, effective_from)
);

-- Each member's TD1 figures for income tax estimates: total claim amounts
-- from the federal and provincial TD1 (NULL = not entered, so the basic
-- personal amount is used) and extra tax deducted from each pay.
CREATE TABLE IF NOT EXISTS member_tax_claims (
    org_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    federal_claim DOUBLE PRECISION,
    provincial_claim DOUBLE PRECISION,
    additional_tax DOUBLE PRECISION NOT NULL DEFAULT 0,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    PRIMARY KEY (org_id, user_id)
);

-- Deductions an admin adds to pay estimates (RRSP, union dues, benefits):
-- a fixed amount per pay week or a percentage of gross pay. user_id NULL
-- means every member; pre_tax ones lower taxable income.
CREATE TABLE IF NOT EXISTS payroll_custom_deductions (
    id SERIAL PRIMARY KEY,
    org_id TEXT NOT NULL,
    user_id TEXT,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('fixed', 'percent')),
    amount DOUBLE PRECISION NOT NULL CHECK (amount > 0),
    pre_tax BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS payroll_custom_deductions_org_idx
    ON payroll_custom_deductions (org_id);

-- When paydays fall: every 7 ('weekly') or 14 ('bi-weekly') days from
-- anchor_payday (YYYY-MM-DD). Each payday pays for the 7 or 14 days ending
-- holdback_days before it (0 = the period ends on payday). 'semi-monthly'
-- paydays fall on first_month_day and second_month_day of every month
-- (31 = the last day); each period runs from the day after the previous
-- payday. When enabled the Hours view offers a Pay Period timeframe.
CREATE TABLE IF NOT EXISTS pay_period_settings (
    org_id TEXT PRIMARY KEY REFERENCES settings(org_id) ON DELETE CASCADE,
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    frequency TEXT NOT NULL DEFAULT 'bi-weekly',
    anchor_payday TEXT NOT NULL,
    holdback_days INTEGER NOT NULL DEFAULT 0,
    first_month_day INTEGER,
    second_month_day INTEGER,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

ALTER TABLE pay_period_settings
    ADD COLUMN IF NOT EXISTS first_month_day INTEGER,
    ADD COLUMN IF NOT EXISTS second_month_day INTEGER;

-- Shift swap and pickup requests between members, approved by an admin.
--   offer:  the owner posts their shift; a coworker claims it.
--   pickup: a member asks to take a coworker's shift; the owner agrees.
--   swap:   the owner trades shift_id for the coworker's swap_shift_id;
--           the coworker agrees.
-- 'open' waits for the other member; 'pending_approval' waits for an admin.
-- claimed_by is whoever takes shift_id (set at once for pickup and swap).
-- Approving moves shift_id to claimed_by (and swap_shift_id to requested_by)
-- in scheduled_shifts. Also created on first use by the app
-- (ensureShiftRequestsTable in src/lib/shift-requests-db.ts).
CREATE TABLE IF NOT EXISTS shift_requests (
    id SERIAL PRIMARY KEY,
    org_id TEXT NOT NULL,
    request_type TEXT NOT NULL CHECK (request_type IN ('offer', 'pickup', 'swap')),
    shift_id INTEGER NOT NULL REFERENCES scheduled_shifts(id) ON DELETE CASCADE,
    swap_shift_id INTEGER REFERENCES scheduled_shifts(id) ON DELETE CASCADE,
    requested_by TEXT NOT NULL,
    target_user_id TEXT,
    claimed_by TEXT,
    note TEXT,
    status TEXT NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'pending_approval', 'approved', 'denied', 'cancelled')),
    claimed_at TIMESTAMP WITH TIME ZONE,
    reviewed_by TEXT,
    reviewed_at TIMESTAMP WITH TIME ZONE,
    review_note TEXT,
    cancelled_by TEXT,
    CHECK ((request_type = 'swap') = (swap_shift_id IS NOT NULL)),
    CHECK (swap_shift_id IS NULL OR swap_shift_id <> shift_id),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_shift_requests_org_status
    ON shift_requests (org_id, status);
-- A shift is in at most one live request at a time.
CREATE UNIQUE INDEX IF NOT EXISTS idx_shift_requests_one_active
    ON shift_requests (shift_id)
    WHERE status IN ('open', 'pending_approval');

-- When a member says they can or can't work, every week. Times are minutes
-- after local midnight in `timezone` (the member's zone when saved); an
-- end_minute at or before start_minute runs past midnight into the next day.
-- Once a member has any 'available' window, shifts outside all of them are
-- flagged; 'unavailable' windows flag shifts that overlap them. The Schedule
-- page only warns, it never refuses a shift. Also created on first use by the
-- app (ensureAvailabilityTable in src/lib/availability-db.ts).
CREATE TABLE IF NOT EXISTS member_availability (
    id SERIAL PRIMARY KEY,
    org_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('available', 'unavailable')),
    weekday SMALLINT NOT NULL CHECK (weekday BETWEEN 0 AND 6),
    start_minute SMALLINT NOT NULL CHECK (start_minute BETWEEN 0 AND 1439),
    end_minute SMALLINT NOT NULL CHECK (end_minute BETWEEN 1 AND 1440),
    timezone TEXT NOT NULL,
    note TEXT,
    CHECK (start_minute <> end_minute),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_member_availability_org_user
    ON member_availability (org_id, user_id);

-- Fixed-window rate limits for actions that spend third-party quota
-- (src/lib/rate-limit.ts creates it on first use too).
CREATE TABLE IF NOT EXISTS rate_limits (
    key TEXT PRIMARY KEY,
    window_start TIMESTAMP WITH TIME ZONE NOT NULL,
    count INTEGER NOT NULL
);
