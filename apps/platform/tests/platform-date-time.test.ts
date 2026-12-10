import assert from "node:assert/strict";
import test from "node:test";

import {
  PLATFORM_TIME_ZONE,
  formatPlatformDate,
  formatPlatformDateTime,
  formatPlatformLongDate,
  platformDate,
  platformIntlLocale,
} from "../lib/platform/date-time";

test("platform date formatting uses Uzbek Latin and the product timezone", () => {
  assert.equal(platformIntlLocale("ru"), "ru-RU");
  assert.equal(platformIntlLocale("uz"), "uz-Latn-UZ");

  const options = { day: "2-digit", month: "2-digit", year: "numeric" } as const;
  const uzbek = formatPlatformDate("2026-08-12", "uz", options);
  const russian = formatPlatformDate("2026-08-12", "ru", options);
  assert.match(uzbek, /12/);
  assert.match(uzbek, /2026/);
  assert.match(russian, /12/);
  assert.match(russian, /2026/);

  assert.equal(platformDate("2026-08-12")?.toISOString(), "2026-08-12T12:00:00.000Z");
  assert.equal(PLATFORM_TIME_ZONE, "Asia/Tashkent");
});

test("platform date helpers preserve a calendar date and reject invalid input safely", () => {
  assert.equal(platformDate("not a date"), null);
  assert.equal(formatPlatformDate("not a date", "uz"), "");
  assert.match(formatPlatformDateTime("2026-08-12T20:30:00.000Z", "uz"), /13/);
});

test("Uzbek billing dates work when the browser has only placeholder month names", (context) => {
  const originalFormat = Object.getOwnPropertyDescriptor(Intl.DateTimeFormat.prototype, "format")!.get!;
  context.mock.getter(Intl.DateTimeFormat.prototype, "format", function (this: Intl.DateTimeFormat) {
    return this.resolvedOptions().locale.startsWith("uz") ? () => "2027 M01 1" : originalFormat.call(this);
  });

  assert.equal(formatPlatformLongDate("2026-12-31T19:00:00Z", "uz"), "1-yanvar, 2027");
  assert.equal(formatPlatformLongDate("2026-12-31T18:59:59Z", "uz"), "31-dekabr, 2026");
  assert.equal(formatPlatformLongDate("2027-09-03", "uz"), "3-sentabr, 2027");
  assert.equal(formatPlatformLongDate("2027-10-03", "uz"), "3-oktabr, 2027");
  assert.equal(formatPlatformLongDate("invalid", "uz"), "");
});
