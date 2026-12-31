import { describe, expect, it } from "bun:test";

import { createSilentLogger } from "../src/whatsapp/silent-logger.ts";

describe("createSilentLogger", () => {
  it("returns a silent no-op logger", () => {
    const logger = createSilentLogger();
    expect(logger.level).toBe("silent");
    expect(logger.trace("trace")).toBeUndefined();
    expect(logger.debug("debug")).toBeUndefined();
    expect(logger.info("info")).toBeUndefined();
    expect(logger.warn("warn")).toBeUndefined();
    expect(logger.error("error")).toBeUndefined();
  });

  it("creates child loggers with the same no-op surface", () => {
    const logger = createSilentLogger();
    const child = logger.child({ module: "test" });
    expect(child).not.toBe(logger);
    expect(child.level).toBe("silent");
    expect(child.trace("trace")).toBeUndefined();
    expect(child.debug("debug")).toBeUndefined();
    expect(child.info("info")).toBeUndefined();
    expect(child.warn("warn")).toBeUndefined();
    expect(child.error("error")).toBeUndefined();
    expect(child.child({ module: "nested" }).level).toBe("silent");
  });
});
