import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

// The iPhone app writes the Marquee colours out again in Swift. They are the
// same design, so a token changed in one place has to change in the other.

const read = (path: string) =>
  readFile(new URL(`../${path}`, import.meta.url), "utf8");

describe("the iPhone app's colours", () => {
  it("are the web's", async () => {
    const [css, swift] = await Promise.all([
      read("src/app/globals.css"),
      read("ios/TVTracker/Views/Theme.swift"),
    ]);
    const web = new Map(
      [...css.matchAll(/--([a-z-]+): #([0-9a-f]{6});/g)].map(([, name, hex]) => [
        name.replace(/-(.)/g, (_, letter: string) => letter.toUpperCase()),
        hex,
      ]),
    );
    const app = [
      ...swift.matchAll(/static let (\w+) = Color\(hex: 0x([0-9a-f]{6})\)/g),
    ].map(([, name, hex]) => [name, hex]);

    expect(app.length).toBeGreaterThan(5);
    expect(app).toEqual(app.map(([name]) => [name, web.get(name)]));
  });
});
