import { describe, expect, it } from "vitest";
import { protectedResourceMetadata } from "@/mcp/oauth-metadata";

describe("protectedResourceMetadata", () => {
  it("names Clock Out and shows the root patmac.ca icon", () => {
    const req = new Request("https://preview.example.com/api/mcp");
    const metadata = protectedResourceMetadata(
      req,
      "https://clerk.example.com",
    );

    expect(metadata.resource_name).toBe("Clock Out");
    expect(metadata.logo_uri).toBe("https://www.patmac.ca/favicon.ico");
    expect(metadata.authorization_servers).toEqual([
      "https://clerk.example.com",
    ]);
  });
});
