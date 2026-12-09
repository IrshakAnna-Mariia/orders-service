import { describe, expect, it } from "vitest";
import type { Category, DeliveryCountry } from "./index";
import {
  calculatePrice,
  roundHalfUpDiv,
  vatRateBpsFor,
  type PriceInput,
  type PriceLine,
  type PriceLineInput,
  type PriceResult,
} from "./pricing";

// Expected values are hand-computed literals (arithmetic in the comments) — never derived from the implementation.
// Notation: line = [subtotal, discount, net, vat, total]; totals = [subtotal, discount, vat, total]. All minor units.

type LineTuple = [number, number, number, number, number];
type TotalsTuple = [number, number, number, number];

const GB = 2000;
const IE = 2300;

const line = (
  productId: string,
  unitPriceMinor: number,
  quantity: number,
  category: Category | null = null,
): PriceLineInput => ({
  productId,
  unitPriceMinor,
  quantity,
  category,
});
const repeat = (
  n: number,
  unitPriceMinor: number,
  quantity: number,
): PriceLineInput[] =>
  Array.from({ length: n }, (_, i) =>
    line(`p${i + 1}`, unitPriceMinor, quantity),
  );

const lineTuple = (l: PriceLine): LineTuple => [
  l.subtotalMinor,
  l.discountMinor,
  l.netMinor,
  l.vatMinor,
  l.totalMinor,
];
const totalsTuple = (r: PriceResult): TotalsTuple => [
  r.subtotalMinor,
  r.discountMinor,
  r.vatMinor,
  r.totalMinor,
];

// Seed products (apps/server/seed/products.json)
const sofaGbp = line("prd_sofa", 74900, 1, "furniture");
const tvGbp = line("prd_tv", 54900, 1, "electronics");
const giftGbp = line("prd_gift", 1005, 1, null);

interface Case {
  id: string;
  name: string;
  input: PriceInput;
  lines?: LineTuple[];
  eachLine?: LineTuple;
  totals: TotalsTuple;
}

const cases: Case[] = [
  {
    id: "C01",
    name: "GB 20% VAT, no coupon",
    // VAT 1000 × 20% = 200
    input: { vatBps: GB, lines: [line("a", 1000, 1, "furniture")] },
    lines: [[1000, 0, 1000, 200, 1200]],
    totals: [1000, 0, 200, 1200],
  },
  {
    id: "C02",
    name: "IE 23% VAT rounds up",
    // 999 × 2 = 1998; VAT 1998 × 23% = 459.54 → 460
    input: { vatBps: IE, lines: [line("a", 999, 2, "electronics")] },
    lines: [[1998, 0, 1998, 460, 2458]],
    totals: [1998, 0, 460, 2458],
  },
  {
    id: "C03",
    name: "rounds discount .5 up and applies VAT on the discounted net",
    // 10% of 1005 = 100.5 → 101; net 904; VAT 20% of 904 = 180.8 → 181 (VAT on undiscounted 1005 would be 201)
    input: {
      vatBps: GB,
      lines: [giftGbp],
      coupon: { discountBps: 1000, category: null },
    },
    lines: [[1005, 101, 904, 181, 1085]],
    totals: [1005, 101, 181, 1085],
  },
  {
    id: "C04",
    name: "rounds discount .4 down (half-up, not ceil)",
    // 10% of 1004 = 100.4 → 100; net 904; VAT 180.8 → 181
    input: {
      vatBps: GB,
      lines: [line("a", 1004, 1)],
      coupon: { discountBps: 1000, category: null },
    },
    lines: [[1004, 100, 904, 181, 1085]],
    totals: [1004, 100, 181, 1085],
  },
  {
    id: "C05",
    name: "rounds VAT .4 down",
    // VAT 1002 × 20% = 200.4 → 200
    input: { vatBps: GB, lines: [line("a", 1002, 1)] },
    lines: [[1002, 0, 1002, 200, 1202]],
    totals: [1002, 0, 200, 1202],
  },
  {
    id: "C06",
    name: "rounds VAT exactly .5 up (IE; GB 20% can never produce .5)",
    // VAT 50 × 23% = 11.5 → 12
    input: { vatBps: IE, lines: [line("a", 50, 1)] },
    lines: [[50, 0, 50, 12, 62]],
    totals: [50, 0, 12, 62],
  },
  {
    id: "C06b",
    name: "rounds another VAT tie up",
    // VAT 150 × 23% = 34.5 → 35
    input: { vatBps: IE, lines: [line("a", 150, 1)] },
    lines: [[150, 0, 150, 35, 185]],
    totals: [150, 0, 35, 185],
  },
  {
    id: "C07",
    name: "category coupon (SOFA20) discounts only matching lines on a mixed cart",
    // sofa: 20% of 74900 = 14980; net 59920; VAT 59920 × 20% = 11984
    // tv: no discount; VAT 54900 × 20% = 10980.  gift (uncategorised): no discount; VAT 1005 × 20% = 201
    // check: 130805 − 14980 + 23165 = 138990
    input: {
      vatBps: GB,
      lines: [sofaGbp, tvGbp, giftGbp],
      coupon: { discountBps: 2000, category: "furniture" },
    },
    lines: [
      [74900, 14980, 59920, 11984, 71904],
      [54900, 0, 54900, 10980, 65880],
      [1005, 0, 1005, 201, 1206],
    ],
    totals: [130805, 14980, 23165, 138990],
  },
  {
    id: "C08",
    name: "null-category coupon (WELCOME10) discounts every line, including uncategorised",
    // sofa 7490 → net 67410, VAT 13482; tv 5490 → net 49410, VAT 9882; gift 100.5 → 101 → net 904, VAT 180.8 → 181
    // discount 7490 + 5490 + 101 = 13081; VAT 13482 + 9882 + 181 = 23545; check: 130805 − 13081 + 23545 = 141269
    input: {
      vatBps: GB,
      lines: [sofaGbp, tvGbp, giftGbp],
      coupon: { discountBps: 1000, category: null },
    },
    lines: [
      [74900, 7490, 67410, 13482, 80892],
      [54900, 5490, 49410, 9882, 59292],
      [1005, 101, 904, 181, 1085],
    ],
    totals: [130805, 13081, 23545, 141269],
  },
  {
    id: "C09",
    name: "100% coupon (FREEBIE) gives total 0 and VAT 0, subtotal still reported",
    // gift 1199 × 3 = 3597, all discounted; tv 62900, all discounted; net 0 → VAT 0
    input: {
      vatBps: IE,
      lines: [
        line("prd_gift", 1199, 3),
        line("prd_tv", 62900, 1, "electronics"),
      ],
      coupon: { discountBps: 10000, category: null },
    },
    lines: [
      [3597, 3597, 0, 0, 0],
      [62900, 62900, 0, 0, 0],
    ],
    totals: [66497, 66497, 0, 0],
  },
  {
    id: "C10",
    name: "12.5% coupon (1250 bps) rounds a .5 tie up, not to even",
    // 12.5% of 20 = 2.5 → 3 (banker's would give 2); net 17; VAT 3.4 → 3
    input: {
      vatBps: GB,
      lines: [line("a", 20, 1)],
      coupon: { discountBps: 1250, category: null },
    },
    lines: [[20, 3, 17, 3, 20]],
    totals: [20, 3, 3, 20],
  },
  {
    id: "C10b",
    name: "12.5% coupon, more ties",
    // 12.5% of 4 = 0.5 → 1; net 3; VAT 0.6 → 1.  12.5% of 12 = 1.5 → 2; net 10; VAT 2
    input: {
      vatBps: GB,
      lines: [line("a", 4, 1), line("b", 12, 1)],
      coupon: { discountBps: 1250, category: null },
    },
    lines: [
      [4, 1, 3, 1, 4],
      [12, 2, 10, 2, 12],
    ],
    totals: [16, 3, 3, 16],
  },
  {
    id: "C11",
    name: "HALF12 on a seed price (cus_004: IE delivery, GBP)",
    // 12.5% of 74900 = 9362.5 → 9363; net 65537; VAT 65537 × 23% = 15073.51 → 15074
    input: {
      vatBps: IE,
      lines: [sofaGbp],
      coupon: { discountBps: 1250, category: null },
    },
    lines: [[74900, 9363, 65537, 15074, 80611]],
    totals: [74900, 9363, 15074, 80611],
  },
  {
    id: "C12",
    name: "electronics coupon (TECH15), IE, quantity 2, mixed cart",
    // sofa 86900: no discount, VAT 86900 × 23% = 19987
    // headphones 22999 × 2 = 45998; 15% = 6899.7 → 6900; net 39098; VAT 8992.54 → 8993
    // gift 1199: no discount; VAT 275.77 → 276
    input: {
      vatBps: IE,
      lines: [
        line("prd_sofa", 86900, 1, "furniture"),
        line("prd_headphones", 22999, 2, "electronics"),
        line("prd_gift", 1199, 1),
      ],
      coupon: { discountBps: 1500, category: "electronics" },
    },
    lines: [
      [86900, 0, 86900, 19987, 106887],
      [45998, 6900, 39098, 8993, 48091],
      [1199, 0, 1199, 276, 1475],
    ],
    totals: [134097, 6900, 29256, 156453],
  },
  {
    id: "C13",
    name: "quantity multiplies before the discount is rounded",
    // 1005 × 3 = 3015; 10% = 301.5 → 302; net 2713; VAT 542.6 → 543
    input: {
      vatBps: GB,
      lines: [line("a", 1005, 3)],
      coupon: { discountBps: 1000, category: null },
    },
    lines: [[3015, 302, 2713, 543, 3256]],
    totals: [3015, 302, 543, 3256],
  },
  {
    id: "C14",
    name: "rounds the discount per line, not on the order sum",
    // each line: 100.5 → 101, so order discount 202 (10% of the order sum 2010 would give 201)
    input: {
      vatBps: GB,
      lines: [
        line("a", 1005, 1, "furniture"),
        line("b", 1005, 1, "electronics"),
      ],
      coupon: { discountBps: 1000, category: null },
    },
    lines: [
      [1005, 101, 904, 181, 1085],
      [1005, 101, 904, 181, 1085],
    ],
    totals: [2010, 202, 362, 2170],
  },
  {
    id: "C15",
    name: "rounds VAT per line, not on the order sum",
    // each line: 11.5 → 12, so order VAT 24 (23% of the order net 100 would give 23)
    input: { vatBps: IE, lines: [line("a", 50, 1), line("b", 50, 1)] },
    lines: [
      [50, 0, 50, 12, 62],
      [50, 0, 50, 12, 62],
    ],
    totals: [100, 0, 24, 124],
  },
  {
    id: "C16",
    name: "large quantity stays a safe integer",
    // 999999 × 99 = 98,999,901; VAT 19,799,980.2 → 19,799,980
    input: { vatBps: GB, lines: [line("a", 999999, 99)] },
    lines: [[98999901, 0, 98999901, 19799980, 118799881]],
    totals: [98999901, 0, 19799980, 118799881],
  },
  {
    id: "C16b",
    name: "quantity 999 (beyond the zod limit of 99) is still exact",
    // 999999 × 999 = 998,999,001; VAT 229,769,770.23 → 229,769,770
    input: { vatBps: IE, lines: [line("a", 999999, 999)] },
    lines: [[998999001, 0, 998999001, 229769770, 1228768771]],
    totals: [998999001, 0, 229769770, 1228768771],
  },
  {
    id: "C17",
    name: "50-line cart: order subtotal above 2^31 stays exact",
    // 50 × 98,999,901 = 4,949,995,050; 50 × 19,799,980 = 989,999,000
    input: { vatBps: GB, lines: repeat(50, 999999, 99) },
    eachLine: [98999901, 0, 98999901, 19799980, 118799881],
    totals: [4949995050, 0, 989999000, 5939994050],
  },
  {
    id: "C17b",
    name: "50-line cart with a 12.5% coupon",
    // per line: 12.5% of 98,999,901 = 12,374,987.625 → 12,374,988; net 86,624,913; VAT 19,923,729.99 → 19,923,730
    // order discount 50 × 12,374,988 = 618,749,400; VAT 50 × 19,923,730 = 996,186,500
    input: {
      vatBps: IE,
      lines: repeat(50, 999999, 99),
      coupon: { discountBps: 1250, category: null },
    },
    eachLine: [98999901, 12374988, 86624913, 19923730, 106548643],
    totals: [4949995050, 618749400, 996186500, 5327432150],
  },
  {
    id: "C18",
    name: "zero-price line gives zeros (no NaN, no -0)",
    input: { vatBps: GB, lines: [line("a", 0, 5)] },
    lines: [[0, 0, 0, 0, 0]],
    totals: [0, 0, 0, 0],
  },
  {
    id: "C19",
    name: "category coupon matching no line is not rejected here (caller returns COUPON_NOT_APPLICABLE)",
    // uncategorised line never matches a category coupon; VAT 1005 × 20% = 201
    input: {
      vatBps: GB,
      lines: [giftGbp],
      coupon: { discountBps: 2000, category: "furniture" },
    },
    lines: [[1005, 0, 1005, 201, 1206]],
    totals: [1005, 0, 201, 1206],
  },
];

describe("calculatePrice", () => {
  it.each(cases)("$id $name", ({ input, lines, eachLine, totals }) => {
    const result = calculatePrice(input);
    const actualLines = result.lines.map(lineTuple);
    if (lines) expect(actualLines).toEqual(lines);
    if (eachLine) expect(actualLines).toEqual(input.lines.map(() => eachLine));
    expect(totalsTuple(result)).toEqual(totals);
  });

  it("C18 returns +0, not -0", () => {
    const result = calculatePrice({ vatBps: GB, lines: [line("a", 0, 5)] });
    for (const value of [
      ...lineTuple(result.lines[0]!),
      ...totalsTuple(result),
    ])
      expect(Object.is(value, 0)).toBe(true);
  });

  it("C20 keeps input line order and echoes productId", () => {
    const result = calculatePrice({
      vatBps: GB,
      lines: [line("zeta", 100, 1), line("alpha", 200, 1)],
    });
    expect(result.lines.map((l) => l.productId)).toEqual(["zeta", "alpha"]);
  });
});

describe("roundHalfUpDiv (a × b / c rounded half-up)", () => {
  it.each([
    [1005, 1000, 10000, 101], // 100.5 → 101
    [1004, 1000, 10000, 100], // 100.4 → 100
    [20, 1250, 10000, 3], // 2.5 → 3
    [4, 1250, 10000, 1], // 0.5 → 1
    [50, 2300, 10000, 12], // 11.5 → 12
    [1002, 2000, 10000, 200], // 200.4 → 200
    [0, 2000, 10000, 0],
    [1, 1, 3, 0], // odd divisor: 0.333 → 0
    [2, 1, 3, 1], // 0.667 → 1
    [3, 1, 2, 2], // 1.5 → 2
    [998999001, 2300, 10000, 229769770], // 229,769,770.23 → 229,769,770
  ])("%i × %i / %i → %i", (a, b, c, expected) => {
    expect(roundHalfUpDiv(a, b, c)).toBe(expected);
  });
});

describe("vatRateBpsFor", () => {
  it("returns the standard rate in basis points per delivery country (A-03)", () => {
    expect(vatRateBpsFor("GB")).toBe(2000);
    expect(vatRateBpsFor("IE")).toBe(2300);
  });

  it("throws for an unsupported country", () => {
    expect(() => vatRateBpsFor("FR" as DeliveryCountry)).toThrow(RangeError);
  });
});

describe("guards (programmer errors; user input is validated by zod before pricing)", () => {
  const ok = line("a", 100, 1);
  it.each<[string, PriceInput]>([
    ["empty cart", { vatBps: GB, lines: [] }],
    ["quantity 0", { vatBps: GB, lines: [line("a", 100, 0)] }],
    ["negative quantity", { vatBps: GB, lines: [line("a", 100, -1)] }],
    ["fractional quantity", { vatBps: GB, lines: [line("a", 100, 1.5)] }],
    ["negative price", { vatBps: GB, lines: [line("a", -1, 1)] }],
    ["fractional price", { vatBps: GB, lines: [line("a", 10.5, 1)] }],
    ["NaN price", { vatBps: GB, lines: [line("a", Number.NaN, 1)] }],
    ["VAT bps below 0", { vatBps: -1, lines: [ok] }],
    ["VAT bps above 10000", { vatBps: 10001, lines: [ok] }],
    ["fractional VAT bps", { vatBps: 20.5, lines: [ok] }],
    [
      "coupon bps 0",
      { vatBps: GB, lines: [ok], coupon: { discountBps: 0, category: null } },
    ],
    [
      "coupon bps above 10000",
      {
        vatBps: GB,
        lines: [ok],
        coupon: { discountBps: 10001, category: null },
      },
    ],
    [
      "fractional coupon bps",
      {
        vatBps: GB,
        lines: [ok],
        coupon: { discountBps: 1250.5, category: null },
      },
    ],
    [
      "line subtotal beyond 2^53",
      { vatBps: GB, lines: [line("a", 2 ** 52, 4)] },
    ],
  ])("rejects %s with RangeError", (_name, input) => {
    expect(() => calculatePrice(input)).toThrow(RangeError);
  });

  it.each([
    [-1, 1, 1],
    [1, -1, 1],
    [1, 1, 0],
    [1.5, 1, 1],
  ])("roundHalfUpDiv(%d, %d, %d) throws RangeError", (a, b, c) => {
    expect(() => roundHalfUpDiv(a, b, c)).toThrow(RangeError);
  });
});

// ---------- Seeded property tests (deterministic; no extra dependency) ----------

const SEED = 20261209;
const CARTS = 500;

/** mulberry32: tiny deterministic PRNG. Floats are used only to pick test inputs, never in pricing. */
function mulberry32(seed: number) {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
type Rnd = () => number;
const int = (rnd: Rnd, min: number, max: number) =>
  min + Math.floor(rnd() * (max - min + 1));
const pick = <T>(rnd: Rnd, items: readonly T[]): T =>
  items[int(rnd, 0, items.length - 1)]!;
const CATEGORIES: (Category | null)[] = ["furniture", "electronics", null];

function randomCart(rnd: Rnd): PriceInput {
  const lines = Array.from({ length: int(rnd, 1, 20) }, (_, i) =>
    line(
      `p${i}`,
      int(rnd, 0, 10_000_000),
      int(rnd, 1, 99),
      pick(rnd, CATEGORIES),
    ),
  );
  const coupon =
    rnd() < 0.3
      ? undefined
      : { discountBps: int(rnd, 1, 10000), category: pick(rnd, CATEGORIES) };
  return { vatBps: pick(rnd, [GB, IE]), lines, ...(coupon ? { coupon } : {}) };
}

function shuffled<T>(rnd: Rnd, items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = int(rnd, 0, i);
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

const byProduct = (r: PriceResult) =>
  Object.fromEntries(r.lines.map((l) => [l.productId, l]));
const sumOf = (r: PriceResult, key: keyof Omit<PriceLine, "productId">) =>
  r.lines.reduce((acc, l) => acc + l[key], 0);

describe(`invariants (seed ${SEED}, ${CARTS} random carts)`, () => {
  const rnd = mulberry32(SEED);
  const carts = Array.from({ length: CARTS }, () => randomCart(rnd));

  it("order totals equal the sums of the lines", () => {
    carts.forEach((input, i) => {
      const r = calculatePrice(input);
      const msg = `seed ${SEED} cart ${i}`;
      expect(r.subtotalMinor, msg).toBe(sumOf(r, "subtotalMinor"));
      expect(r.discountMinor, msg).toBe(sumOf(r, "discountMinor"));
      expect(r.vatMinor, msg).toBe(sumOf(r, "vatMinor"));
      expect(r.totalMinor, msg).toBe(sumOf(r, "totalMinor"));
      expect(r.subtotalMinor - r.discountMinor + r.vatMinor, msg).toBe(
        r.totalMinor,
      );
    });
  });

  it("every line reconciles and every amount is a safe non-negative integer", () => {
    carts.forEach((input, i) => {
      const r = calculatePrice(input);
      r.lines.forEach((l, j) => {
        const msg = `seed ${SEED} cart ${i} line ${j}`;
        const src = input.lines[j]!;
        expect(l.subtotalMinor, msg).toBe(src.unitPriceMinor * src.quantity);
        expect(l.netMinor, msg).toBe(l.subtotalMinor - l.discountMinor);
        expect(l.totalMinor, msg).toBe(l.netMinor + l.vatMinor);
        expect(l.discountMinor, msg).toBeLessThanOrEqual(l.subtotalMinor);
        for (const v of lineTuple(l))
          expect(Number.isSafeInteger(v) && v >= 0, msg).toBe(true);
      });
      for (const v of totalsTuple(r))
        expect(
          Number.isSafeInteger(v) && v >= 0,
          `seed ${SEED} cart ${i}`,
        ).toBe(true);
    });
  });

  it("discounts only lines the coupon applies to; 100% zeroes eligible lines", () => {
    carts.forEach((input, i) => {
      const r = calculatePrice(input);
      r.lines.forEach((l, j) => {
        const msg = `seed ${SEED} cart ${i} line ${j}`;
        const { coupon } = input;
        const eligible =
          coupon !== undefined &&
          (coupon.category === null ||
            coupon.category === input.lines[j]!.category);
        if (!eligible) expect(l.discountMinor, msg).toBe(0);
        if (eligible && coupon.discountBps === 10000)
          expect([l.netMinor, l.vatMinor, l.totalMinor], msg).toEqual([
            0, 0, 0,
          ]);
      });
    });
  });

  it("result does not depend on line order", () => {
    const shuffleRnd = mulberry32(SEED + 1);
    carts.forEach((input, i) => {
      const original = calculatePrice(input);
      const reordered = calculatePrice({
        ...input,
        lines: shuffled(shuffleRnd, input.lines),
      });
      const msg = `seed ${SEED} cart ${i}`;
      expect(totalsTuple(reordered), msg).toEqual(totalsTuple(original));
      expect(byProduct(reordered), msg).toEqual(byProduct(original));
    });
  });

  it("a higher coupon rate never gives a lower discount or a higher total", () => {
    const bumpRnd = mulberry32(SEED + 2);
    carts.forEach((input, i) => {
      if (!input.coupon) return;
      const higher = {
        ...input.coupon,
        discountBps: Math.min(
          10000,
          input.coupon.discountBps + int(bumpRnd, 1, 1000),
        ),
      };
      const base = calculatePrice(input);
      const more = calculatePrice({ ...input, coupon: higher });
      base.lines.forEach((l, j) => {
        const msg = `seed ${SEED} cart ${i} line ${j}`;
        expect(more.lines[j]!.discountMinor, msg).toBeGreaterThanOrEqual(
          l.discountMinor,
        );
        expect(more.lines[j]!.totalMinor, msg).toBeLessThanOrEqual(
          l.totalMinor,
        );
      });
    });
  });

  it("is pure: same input gives the same output and the input is not mutated", () => {
    carts.slice(0, 50).forEach((input, i) => {
      const frozen = deepFreeze(structuredClone(input));
      expect(calculatePrice(frozen), `seed ${SEED} cart ${i}`).toEqual(
        calculatePrice(frozen),
      );
    });
  });

  it("roundHalfUpDiv is within half a unit of the exact value and rounds ties up (BigInt oracle)", () => {
    const r = mulberry32(SEED + 3);
    for (let i = 0; i < 2000; i++) {
      const a = int(r, 0, 1_000_000_000_000);
      const b = int(r, 0, 10000);
      const c = int(r, 1, 20000);
      const result = BigInt(roundHalfUpDiv(a, b, c));
      const [A, B, C] = [BigInt(a), BigInt(b), BigInt(c)];
      const twiceError = 2n * (result * C - A * B); // 2 × (rounded − exact) × c
      const msg = `seed ${SEED + 3} sample ${i}: ${a} × ${b} / ${c}`;
      expect(twiceError <= C && twiceError >= -C, msg).toBe(true);
      if (twiceError === C || twiceError === -C)
        expect(result * C > A * B, `${msg} (tie must round up)`).toBe(true);
    }
  });
});
