/** @vitest-environment happy-dom */
import { afterEach, expect, test, vi } from "vitest";
import { CSV_BOM, copyText, csvField, csvFilename, downloadCsv, downloadText, neutralizeFormula, toCsv } from "./export";

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

test("csvField: plain text bare, commas / quotes / line breaks quoted with quotes doubled, missing and non-finite values empty", () => {
  expect(csvField("Thorium Bar")).toBe("Thorium Bar");
  expect(csvField("Khadgar's Whisker")).toBe("Khadgar's Whisker");
  expect(csvField("a,b")).toBe('"a,b"');
  expect(csvField('He said "hi"')).toBe('"He said ""hi"""');
  expect(csvField("two\nlines")).toBe('"two\nlines"');
  expect(csvField("cr\rlf")).toBe('"cr\rlf"');
  expect(csvField(" leading and trailing ")).toBe(" leading and trailing ");
  expect(csvField("")).toBe("");
  expect(csvField(null)).toBe("");
  expect(csvField(undefined)).toBe("");
  expect(csvField(0)).toBe("0");
  expect(csvField(-4867)).toBe("-4867");
  expect(csvField(12.5)).toBe("12.5");
  expect(csvField(1e21)).toBe("1e+21");
  expect(csvField(Number.NaN)).toBe("");
  expect(csvField(Number.POSITIVE_INFINITY)).toBe("");
});

test("csvField: a text cell that would run as a formula gets a leading apostrophe; numbers never do", () => {
  // OWASP's four triggers, with and without padding by spaces, a tab or a carriage return in front.
  for (const trigger of ["=1+1", "+123", "-2g 10s", "@SUM(A1)", "  =1+1", "\t=cmd", "   +5"]) {
    expect(csvField(trigger), JSON.stringify(trigger)).toBe(`'${trigger}`);
    expect(neutralizeFormula(trigger)).toBe(`'${trigger}`);
  }
  // Quoted on top, with its own quotes doubled.
  expect(csvField("=HYPERLINK(\"http://evil\")")).toBe('"\'=HYPERLINK(""http://evil"")"');
  // A carriage return in front still counts, and the cell is quoted because the control character rides along.
  expect(csvField("\r=cmd")).toBe('"\'\r=cmd"');
  // Quoted cells are neutralized too, on their value — the formula must not come back once the quotes are read.
  expect(csvField("=1+1,")).toBe('"\'=1+1,"');
  expect(csvField('"=1+1"')).toBe('"""=1+1"""'); // a value that itself starts with a quote is not a formula lead; it is quoted and doubled
  expect(csvField("a\n=1+1")).toBe('"a\n=1+1"'); // an equals sign mid-cell is text, not a formula
  expect(csvField("-")).toBe("'-");
  expect(csvField("--")).toBe("'--");
  expect(csvField("2 - 1")).toBe("2 - 1");
  expect(csvField("1-2")).toBe("1-2");
  expect(csvField("Elixir of the Mongoose")).toBe("Elixir of the Mongoose");
  // Numeric fields stay clean: a negative copper total is a number, not a formula.
  expect(csvField(-1)).toBe("-1");
  expect(csvField(-0.5)).toBe("-0.5");
  expect(csvField("+5")).toBe("'+5"); // but a string that merely looks numeric is still text
});

test("toCsv: header first, CRLF between rows and a CRLF at the end; no rows leaves just the header", () => {
  const csv = toCsv(["Item", "Price (copper)", "Note"], [["Thorium Bar", 2616, null], ['Devil"s, Gauntlets', -1, "line\nbreak"]]);
  expect(csv).toBe('Item,Price (copper),Note\r\nThorium Bar,2616,\r\n"Devil""s, Gauntlets",-1,"line\nbreak"\r\n');
  expect(csv.split("\r\n")).toHaveLength(4); // the trailing CRLF leaves an empty tail
  expect(toCsv(["A"], [])).toBe("A\r\n");
  // Every row is padded to the header: a short row still ends at the line break.
  expect(toCsv(["A", "B", "C"], [["x"], ["y", "z", "w", "extra"]])).toBe("A,B,C\r\nx\r\ny,z,w,extra\r\n");
});

test("csvFilename slugifies and joins: lower-case, runs of anything else a dash, never leading or trailing dashes", () => {
  expect(csvFilename("leveling", "Alchemy", "150-225")).toBe("leveling-alchemy-150-225.csv");
  expect(csvFilename("Market")).toBe("market.csv");
  expect(csvFilename("crafts", "Leatherworking", 250, 300)).toBe("crafts-leatherworking-250-300.csv");
  expect(csvFilename("  Shopping List ", "AH + Vendor")).toBe("shopping-list-ah-vendor.csv");
  expect(csvFilename("", "---")).toBe(".csv");
  expect(csvFilename("Ünïcode", "x_y")).toBe("n-code-x-y.csv");
});

test("downloadCsv writes the BOM + document to an anchor with the filename and downloads it, then defers blob URL revocation", async () => {
  const created: Blob[] = [];
  const revoked: string[] = [];
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob: Blob | MediaSource) => {
    created.push(blob as Blob);
    return `blob:http://localhost/abc-${created.length}`;
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((url: string) => {
    revoked.push(url);
  });
  const clicks: { href: string; download: string }[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    clicks.push({ href: this.href, download: this.download });
    expect(this.isConnected).toBe(true); // clicked while attached, as browsers require
  });
  vi.useFakeTimers();
  try {
    expect(downloadCsv("plan.csv", ["A", "B"], [["x", 1]])).toBe(true);
    expect(clicks).toEqual([{ href: "blob:http://localhost/abc-1", download: "plan.csv" }]);
    expect(revoked).toEqual([]);
    vi.runAllTimers();
    expect(revoked).toEqual(["blob:http://localhost/abc-1"]);
    expect(created).toHaveLength(1);
    expect(created[0]!.type).toBe("text/csv;charset=utf-8");
    expect(document.querySelectorAll("a")).toHaveLength(0); // the helper anchor is gone
    // The BOM rides only on the download, never in the pure document.
    expect(toCsv(["A", "B"], [["x", 1]]).startsWith(CSV_BOM)).toBe(false);
    expect(downloadText("x.txt", "hi", "text/plain")).toBe(true);
    expect(revoked).toEqual(["blob:http://localhost/abc-1"]);
    vi.runAllTimers();
    expect(revoked).toEqual(["blob:http://localhost/abc-1", "blob:http://localhost/abc-2"]);
  } finally {
    vi.useRealTimers();
  }
  expect(await created[0]!.text()).toBe(`${CSV_BOM}A,B\r\nx,1\r\n`);
});

test("downloadText falls back to a data: URL where createObjectURL is missing", () => {
  // A browser without the API at all: the method is gone from URL entirely (shadowed here, since happy-dom
  // inherits it rather than owning it).
  const original = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
  Object.defineProperty(URL, "createObjectURL", { value: undefined, configurable: true, writable: true });
  try {
    const clicks: { href: string; download: string }[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      clicks.push({ href: this.href, download: this.download });
    });
    expect(downloadText("shopping.csv", "a,b")).toBe(true);
    expect(clicks[0]!.download).toBe("shopping.csv");
    expect(clicks[0]!.href.startsWith("data:text/csv;charset=utf-8,a%2Cb")).toBe(true);
    expect(document.querySelectorAll("a")).toHaveLength(0);
  } finally {
    if (original) Object.defineProperty(URL, "createObjectURL", original);
    else delete (URL as { createObjectURL?: unknown }).createObjectURL;
  }
});

test("copyText: the Clipboard API when it is there, the textarea + copy command when it is not, false when nothing works", async () => {
  const writeText = vi.fn(async (_text: string) => {});
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  expect(await copyText("a\nb")).toBe(true);
  expect(writeText).toHaveBeenCalledWith("a\nb");

  // The API throws (a denied permission): the hidden textarea is selected and the legacy command runs.
  writeText.mockRejectedValue(new Error("denied"));
  const exec = vi.fn(() => true);
  document.execCommand = exec;
  expect(await copyText("fallback")).toBe(true);
  expect(exec).toHaveBeenCalledWith("copy");
  expect(document.querySelectorAll("textarea")).toHaveLength(0); // cleaned up

  // No clipboard API, and the legacy command refuses: reported, not thrown.
  Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
  document.execCommand = vi.fn(() => false);
  expect(await copyText("nope")).toBe(false);
  document.execCommand = vi.fn(() => {
    throw new Error("unsupported");
  });
  expect(await copyText("nope")).toBe(false);
});
