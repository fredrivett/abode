import { describe, expect, it } from "vitest";
import { STARTUP_IMAGES, STARTUP_SCREENS } from "./startup-images";

describe("STARTUP_IMAGES", () => {
  it("covers all 12 iPhone and 9 iPad screens, both ways up, light and dark", () => {
    // Pinned so dropping a screen (which then launches on black) shows up here
    expect(STARTUP_SCREENS).toHaveLength(21);
    expect(STARTUP_IMAGES).toHaveLength(21 * 2 * 2);
  });

  it("gives every screen an image of its own size, as held", () => {
    for (const [width, height, ratio] of STARTUP_SCREENS) {
      for (const orientation of ["portrait", "landscape"]) {
        for (const scheme of ["light", "dark"]) {
          const [w, h] =
            orientation === "portrait"
              ? [width * ratio, height * ratio]
              : [height * ratio, width * ratio];
          expect(
            STARTUP_IMAGES.find(
              (image) =>
                image.width === w &&
                image.height === h &&
                image.media.startsWith(`(device-width: ${width}px)`) &&
                image.media.includes(`ratio: ${ratio})`) &&
                image.media.includes(orientation) &&
                image.media.includes(scheme),
            ),
            `${width}x${height}@${ratio} ${orientation} ${scheme}`,
          ).toBeDefined();
        }
      }
    }
  });

  it("puts a screen sharing its width ahead of the width-only image it would otherwise get", () => {
    // iOS uses the first match. The 8 Plus (414×736 @3x) shares its width
    // with the XS Max (414×896 @3x), which only iOS 27 can't tell apart
    const index = (width: number, height: number) =>
      STARTUP_IMAGES.findIndex(
        (image) =>
          image.width === width &&
          image.height === height &&
          image.media.includes("light"),
      );
    const plus = STARTUP_IMAGES[index(1242, 2208)];
    expect(plus?.media).toContain("(device-height: 736px)");
    expect(STARTUP_IMAGES[index(1242, 2688)]?.media).not.toContain(
      "device-height",
    );
    expect(index(1242, 2208)).toBeLessThan(index(1242, 2688));
  });

  it("matches each query to one image", () => {
    const media = STARTUP_IMAGES.map((image) => image.media);
    expect(new Set(media).size).toBe(media.length);
    const names = STARTUP_IMAGES.map((image) => image.name);
    expect(new Set(names).size).toBe(names.length);
  });
});
