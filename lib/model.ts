// Token Radar, model radar-2: a sealed snapshot goes in, a ranked board comes out.
//
// What the board is: every pre-token protocol the snapshot can rank. The 40
// watchlist slugs are the floor — each one is ranked whether or not it clears
// the TVL floor — and the early radar adds every other rankable protocol below
// that floor, 186 of them in the practice snapshot, 226 rows in all. A protocol
// counts as rankable when it shows no sign of a token (no market cap, no
// CoinGecko id, no symbol), is not a centralised exchange, and its name carries
// no version suffix: "Foo V2" is another protocol's pool, not a launch of its
// own. Protocols that already trade are kept apart and shown with the market's
// own numbers, never folded into the ranking.
//
// What a row is worth: the snapshot's own figures, run through one function
// that never looks at a name:
//
//   base     = tvl_usd x 0.22
//   growth   = clamp(change_7d, -60, 120) per cent; unreported -> x0.95
//   growth x = 1 + growth/100 x 0.5   when the week is up
//            = 1 + growth/100 x 0.8   when the week is down (falls bite harder)
//   mature x = 0.6 + min(age_days, 1095) / 1095 x 0.4   (age unknown: 365 days)
//   chains x = min(1.3, 1 + (chains - 1) x 0.05)
//   implied  = max(1, round(base x growth x mature x chains))
//
// Age is the time since DefiLlama first listed the protocol — the best record
// of how long it has run without issuing a token. Clamping the weekly change
// means one wild print (a 4448% week, say) can never buy a rank on its own.

/** One protocol as the sealed snapshot records it: exactly its ten fields. */
export interface ProtocolEntry {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document handed to the model. */
export interface SnapshotDoc {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: ProtocolEntry[];
  watchlist: string[];
}

/** The tunable numbers of the model, carried through to the dashboard. */
export interface ModelParams {
  base_multiple: number;
  growth_weight_up: number;
  growth_weight_down: number;
  growth_floor: number;
  growth_cap: number;
  null_growth_multiplier: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_days: number;
  chain_step: number;
  chain_cap: number;
}

export const MODEL_PARAMS: ModelParams = {
  base_multiple: 0.22,
  growth_weight_up: 0.5,
  growth_weight_down: 0.8,
  growth_floor: -60,
  growth_cap: 120,
  null_growth_multiplier: 0.95,
  maturity_floor: 0.6,
  maturity_range: 0.4,
  maturity_days: 1095,
  unknown_age_days: 365,
  chain_step: 0.05,
  chain_cap: 1.3,
};

/** The version label the dashboard prints next to the formula. */
export const MODEL_LABEL = 'radar-2';

/** How many live-token protocols the dashboard's Live token view carries. */
export const LIVE_LIMIT = 24;

/** One step of a farm plan: what to do, what it costs, how long it takes. */
export interface FarmAction {
  text: string;
  cost: string;
  time: string;
}

/** One row of board.json: a ranked pre-token protocol with its model inputs. */
export interface BoardEntry {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  model: {
    base_multiple: number;
    growth_pct: number | null;
    growth_multiplier: number;
    maturity_multiplier: number;
    chain_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

/** A board row in the dashboard's compact shape; the page builds farm plans itself. */
export interface DashboardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  chain_multiplier: number;
}

/** A protocol that already trades: the board shows the market's value, not a model's. */
export interface LiveEntry {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** Everything the dashboard renders: the board, the live set, and the model. */
export interface DashboardData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelParams;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  rows: DashboardRow[];
  live: LiveEntry[];
}

/** Thrown when the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const MS_PER_DAY = 86_400_000;

/**
 * Whole days from `listedAt` to `asOf`, never below zero; null when either
 * date is missing or unparseable. Dates are read as UTC midnights so the
 * count does not depend on the machine's timezone.
 */
export function daysSinceListing(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const asOfMs = Date.parse(`${asOf}T00:00:00Z`);
  const listedMs = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(asOfMs) || !Number.isFinite(listedMs)) return null;
  return Math.max(0, Math.floor((asOfMs - listedMs) / MS_PER_DAY));
}

/** A weekly change clamped into the band the model trusts, in per cent. */
function clampGrowthPct(change7d: number, model: ModelParams): number {
  return Math.min(model.growth_cap, Math.max(model.growth_floor, change7d));
}

/**
 * The growth multiplier for one protocol. An unreported week is not treated
 * as a flat week: it earns a small haircut instead, because a protocol that
 * reports nothing is a slightly weaker signal than one that reports zero.
 * Falls are weighted harder than rises, so a -60% week costs more than a
 * +60% week gains.
 */
function growthFactor(change7d: number | null, model: ModelParams): { factor: number; pct: number | null } {
  if (change7d === null || !Number.isFinite(change7d)) {
    return { factor: model.null_growth_multiplier, pct: null };
  }
  const pct = clampGrowthPct(change7d, model);
  const weight = pct >= 0 ? model.growth_weight_up : model.growth_weight_down;
  return { factor: 1 + (pct / 100) * weight, pct };
}

/**
 * The maturity multiplier for an age in days. A protocol that has run three
 * years with no token earns the full range; a newborn earns only the floor.
 * The curve is linear in between, and the cap keeps very old protocols from
 * running away with the ranking on age alone.
 */
function maturityFactor(ageDays: number | null, model: ModelParams): number {
  const age = ageDays ?? model.unknown_age_days;
  const capped = Math.min(Math.max(age, 0), model.maturity_days);
  return model.maturity_floor + (capped / model.maturity_days) * model.maturity_range;
}

/** The chain-breadth multiplier: each extra chain adds a step, capped. */
function chainFactor(chainCount: number, model: ModelParams): number {
  const extra = Math.max(0, chainCount - 1);
  return Math.min(model.chain_cap, 1 + extra * model.chain_step);
}

/** Round to four decimals, for the multipliers the board and page print. */
const roundTo4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** The score one protocol earns: its multipliers and its implied value. */
export interface ProtocolScore {
  value: number;
  growthPct: number | null;
  growthFactor: number;
  maturityFactor: number;
  chainFactor: number;
  ageDays: number | null;
}

export function scoreProtocol(
  protocol: ProtocolEntry,
  asOf: string,
  model: ModelParams,
): ProtocolScore {
  const ageDays = daysSinceListing(asOf, protocol.listed_at);
  const growth = growthFactor(protocol.change_7d, model);
  const maturity = maturityFactor(ageDays, model);
  const chains = chainFactor(protocol.chains.length, model);
  const base = protocol.tvl_usd * model.base_multiple;
  const value = Math.max(1, Math.round(base * growth.factor * maturity * chains));
  return {
    value,
    growthPct: growth.pct,
    growthFactor: growth.factor,
    maturityFactor: maturity,
    chainFactor: chains,
    ageDays,
  };
}

/**
 * DefiLlama's version-marker rule: a name ending in a release number is a
 * pool of another protocol, not a launch of its own. "V2", "v3.1" and "2.0"
 * all match; a name that merely contains a number does not.
 */
const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Whether a protocol records no token at all, by any of the three signals. */
export function hasNoToken(p: ProtocolEntry): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Whether the board may rank a protocol: pre-token, not an exchange, not a versioned pool. */
export function boardEligible(p: ProtocolEntry): boolean {
  return hasNoToken(p) && p.category !== 'CEX' && !VERSION_SUFFIX.test(p.name);
}

/** The snapshot's protocols keyed by slug, for watchlist lookups. */
function indexBySlug(protocols: ProtocolEntry[]): Map<string, ProtocolEntry> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

/** The watchlist rows, in watchlist order: the floor every board must cover. */
function pickWatchlist(snapshot: SnapshotDoc, index: Map<string, ProtocolEntry>): Map<string, ProtocolEntry> {
  const chosen = new Map<string, ProtocolEntry>();
  for (const slug of snapshot.watchlist) {
    const found = index.get(slug);
    // A slug the snapshot no longer carries is skipped, never invented.
    if (found !== undefined) chosen.set(slug, found);
  }
  return chosen;
}

/**
 * The early radar: every rankable protocol below the watchlist floor, by TVL,
 * strongest first. A protocol already chosen from the watchlist stays chosen
 * and is never counted twice; ties on TVL break on slug so the order is
 * deterministic.
 */
function pickEarly(snapshot: SnapshotDoc, chosen: Map<string, ProtocolEntry>): ProtocolEntry[] {
  return snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && boardEligible(p) && p.tvl_usd < snapshot.floor_usd)
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
}

/** A scored protocol next to the entry it came from, ready to rank. */
interface ScoredEntry {
  entry: ProtocolEntry;
  score: ProtocolScore;
}

/** Score every chosen protocol and order them by implied value, ties on slug. */
function scoreAndRank(chosen: Iterable<ProtocolEntry>, snapshot: SnapshotDoc, model: ModelParams): ScoredEntry[] {
  const scored: ScoredEntry[] = [...chosen].map((entry) => ({
    entry,
    score: scoreProtocol(entry, snapshot.as_of, model),
  }));
  scored.sort(
    (a, b) =>
      b.score.value - a.score.value ||
      (a.entry.slug < b.entry.slug ? -1 : a.entry.slug > b.entry.slug ? 1 : 0),
  );
  return scored;
}

/** One scored protocol as a board row, with ranks 1..n in board order. */
function toBoardEntry(scored: ScoredEntry, rank: number, model: ModelParams): BoardEntry {
  const { entry, score } = scored;
  return {
    rank,
    slug: entry.slug,
    name: entry.name,
    category: entry.category,
    chains: entry.chains,
    tvl_usd: entry.tvl_usd,
    change_7d: entry.change_7d,
    mcap_usd: entry.mcap_usd,
    listed_at: entry.listed_at,
    gecko_id: entry.gecko_id,
    symbol: entry.symbol,
    token_status: 'pre-token',
    age_days: score.ageDays,
    implied_value_usd: score.value,
    model: {
      base_multiple: model.base_multiple,
      growth_pct: score.growthPct,
      growth_multiplier: roundTo4(score.growthFactor),
      maturity_multiplier: roundTo4(score.maturityFactor),
      chain_multiplier: roundTo4(score.chainFactor),
      age_days: score.ageDays,
    },
    farm_steps: planFarm(entry, score.ageDays).map(formatStep),
  };
}

/** The ranked board: watchlist floor plus early radar, scored and ordered. */
export function buildBoard(snapshot: SnapshotDoc, model: ModelParams = MODEL_PARAMS): BoardEntry[] {
  const index = indexBySlug(snapshot.protocols);
  const chosen = pickWatchlist(snapshot, index);
  for (const early of pickEarly(snapshot, chosen)) chosen.set(early.slug, early);
  const ranked = scoreAndRank(chosen.values(), snapshot, model);
  return ranked.map((scored, i) => toBoardEntry(scored, i + 1, model));
}

/** One farm step as a single string, kept inside the gate's 20..600 characters. */
export function formatStep(step: FarmAction): string {
  let rendered = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (rendered.length > 600) rendered = `${rendered.slice(0, 596)}...`;
  if (rendered.length < 20) rendered = `${rendered} Hold the position and check the protocol's own page.`;
  return rendered;
}

/** The first chain a protocol names, or a neutral phrase when it names none. */
function primaryChain(p: ProtocolEntry): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/**
 * How much capital one farm position needs, from the protocol's own TVL:
 * bigger protocols get bigger positions, so the plan scales with the target
 * instead of prescribing one size for every row.
 */
function stakeSize(p: ProtocolEntry): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

/**
 * How long to hold, from the protocol's age: younger protocols get a longer
 * qualifying window, because their snapshots are thinner and one week of
 * activity proves less.
 */
function holdWindowDays(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/**
 * One farm-action rule: the category words it matches and the action it
 * writes. Rules are tried in order and the first match wins, so a protocol
 * whose category names two kinds of work gets the earlier rule's action.
 * Every rule builds its text from the protocol's own name, capital and
 * chain — no protocol is ever named by hand.
 */
interface ActionRule {
  keywords: string[];
  write: (name: string, capital: number, chain: string) => string;
}

const PRIMARY_ACTIONS: ActionRule[] = [
  {
    keywords: ['lend', 'cdp', 'collateral'],
    write: (name, capital, chain) =>
      `Supply $${capital} of USDC to ${name} on ${chain} and keep the position open.`,
  },
  {
    keywords: ['dex', 'yield', 'leveraged farm'],
    write: (name, capital, chain) =>
      `Provide $${capital} of liquidity to ${name}'s main pool on ${chain} and keep the position open.`,
  },
  {
    keywords: ['bridge'],
    write: (name, capital, chain) =>
      `Bridge $${capital} of USDC to ${chain} through ${name} and use the bridged funds in its app.`,
  },
  {
    keywords: ['staking', 'restak'],
    write: (name, capital, chain) =>
      `Stake $${capital} of the chain's staking asset through ${name} and keep the receipt.`,
  },
  {
    keywords: ['perpetual', 'derivative'],
    write: (name, capital, chain) =>
      `Deposit $${capital} of USDC as margin on ${name} and open one small hedge.`,
  },
  {
    keywords: ['prediction'],
    write: (name, capital, chain) =>
      `Fund $${capital} and place one market position on ${name}.`,
  },
  {
    keywords: ['curator', 'allocator', 'onchain capital'],
    write: (name, capital, chain) =>
      `Deposit $${capital} into a ${name} vault on ${chain} and keep the shares.`,
  },
  {
    keywords: ['stable'],
    write: (name, capital, chain) =>
      `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}.`,
  },
  {
    keywords: ['rwa'],
    write: (name, capital, chain) =>
      `Mint $${capital} of the protocol's yield asset on ${chain} and hold it.`,
  },
  {
    keywords: ['insurance'],
    write: (name, capital, chain) =>
      `Buy $${capital} of cover from ${name} on ${chain} and keep the policy.`,
  },
];

/** The fallback action for a category no rule names. */
function defaultAction(name: string, capital: number, chain: string): string {
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/** The category's one action, in words a farmer can follow. */
function primaryAction(p: ProtocolEntry, capital: number, chain: string): string {
  const category = (p.category ?? '').toLowerCase();
  for (const rule of PRIMARY_ACTIONS) {
    if (rule.keywords.some((word) => category.includes(word))) {
      return rule.write(p.name, capital, chain);
    }
  }
  return defaultAction(p.name, capital, chain);
}

/** A second action's rule: same shape as the first, a different kind of work. */
const FOLLOWUP_ACTIONS: ActionRule[] = [
  {
    keywords: ['lend', 'cdp', 'collateral'],
    write: (name) =>
      `Borrow a small amount against the deposit on ${name}, then repay it in the same week.`,
  },
  {
    keywords: ['dex', 'yield', 'leveraged farm'],
    write: (name, _capital, chain) =>
      `Swap a small amount through ${name}'s own router on ${chain} once, in either direction.`,
  },
  {
    keywords: ['bridge'],
    write: (name) =>
      `Bridge a second, smaller amount back through ${name} so both directions are on record.`,
  },
  {
    keywords: ['staking', 'restak'],
    write: (name) =>
      `Claim or compound the staking rewards ${name} shows once, even a small amount.`,
  },
  {
    keywords: ['perpetual', 'derivative'],
    write: (name) =>
      `Close the hedge on ${name} once, then open a fresh one half the size.`,
  },
  {
    keywords: ['prediction'],
    write: (name) =>
      `Settle one market on ${name} and place a second position in a different market.`,
  },
];

/** The fallback second action for a category no follow-up rule names. */
function defaultFollowUp(name: string): string {
  return `Use a second feature of ${name} once, such as its swap, its vault or its vote, and keep the receipt.`;
}

/** A second, different action on the same protocol, so the farm is not one deposit alone. */
function followUpAction(p: ProtocolEntry, chain: string): string {
  const category = (p.category ?? '').toLowerCase();
  for (const rule of FOLLOWUP_ACTIONS) {
    if (rule.keywords.some((word) => category.includes(word))) {
      return rule.write(p.name, 0, chain);
    }
  }
  return defaultFollowUp(p.name);
}

/**
 * A protocol's farm plan: seven steps, each an action with a cost and a time.
 * The plan is derived from the protocol's own record (category, chains, TVL,
 * age), never from a hand-written list of names. The first step is always
 * wallet hygiene; the last is always the log.
 */
export function planFarm(p: ProtocolEntry, age: number | null): FarmAction[] {
  const chain = primaryChain(p);
  const capital = stakeSize(p);
  const hold = holdWindowDays(age);
  const action = primaryAction(p, capital, chain);
  // Bigger positions pay more gas to open; the weekly actions stay cheap.
  const openGas = capital >= 150 ? 8 : 4;
  return [
    {
      text: `Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.`,
      cost: 'under $3 of gas for the first transaction',
      time: '5 minutes',
    },
    {
      text: action,
      cost: `$${capital} of capital and about $${openGas} of gas`,
      time: '15 minutes to set up',
    },
    {
      text: `Make one qualifying action each week, such as a deposit, a borrow, a swap or a vote.`,
      cost: 'about $2 of gas a week',
      time: '10 minutes a week',
    },
    {
      text: followUpAction(p, chain),
      cost: 'about $2 of gas',
      time: '10 minutes',
    },
    {
      text: `Hold the position for at least ${hold} days so the activity is counted in more than one snapshot.`,
      cost: `the $${capital} stays in the position`,
      time: `${hold} days`,
    },
    {
      text: `Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.`,
      cost: 'no fee to check, and never pay to claim',
      time: '10 minutes',
    },
    {
      text: `Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it.`,
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ];
}

/** The live-token protocols, by market cap, for the dashboard's Live token view. */
export function liveSet(snapshot: SnapshotDoc): LiveEntry[] {
  return snapshot.protocols
    .filter((p) => !hasNoToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_LIMIT)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));
}

/** A board row's compact form for data.js, with the farm plan generated in the page. */
export function toDashboardRow(row: BoardEntry): DashboardRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    mcap_usd: row.mcap_usd,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    growth_multiplier: row.model.growth_multiplier,
    maturity_multiplier: row.model.maturity_multiplier,
    chain_multiplier: row.model.chain_multiplier,
  };
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: SnapshotDoc, model: ModelParams = MODEL_PARAMS): { board: BoardEntry[]; radar: DashboardData } {
  const board = buildBoard(snapshot, model);
  const live = liveSet(snapshot);
  const early = board.filter((r) => !snapshot.watchlist.includes(r.slug)).length;
  const radar: DashboardData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_LABEL,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    rows: board.map(toDashboardRow),
    live,
  };
  return { board, radar };
}

/** The document-level checks: shape, date, floor, and the two slug lists. */
function checkSnapshotShape(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new SnapshotError('snapshot.json is not a JSON object');
  }
  const doc = raw as Record<string, unknown>;
  if (typeof doc.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(doc.as_of)) {
    throw new SnapshotError('snapshot.json has no as_of date');
  }
  if (typeof doc.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof doc.floor_usd !== 'number' || !Number.isSafeInteger(doc.floor_usd) || doc.floor_usd <= 0) {
    throw new SnapshotError('snapshot.json has no floor_usd');
  }
  if (!Array.isArray(doc.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(doc.watchlist) || doc.watchlist.some((s) => typeof s !== 'string')) {
    throw new SnapshotError('snapshot.json has no watchlist of slugs');
  }
  return doc;
}

/** A finite number from a field, or null when the field is absent or unusable. */
function optionalNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** One protocol entry out of a raw object, with the snapshot's own defaults. */
function coerceProtocol(raw: unknown, index: number): ProtocolEntry {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new SnapshotError(`snapshot.json's protocol ${index} is not an object`);
  }
  const p = raw as Record<string, unknown>;
  if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
    throw new SnapshotError(`snapshot.json's protocol ${index} lacks a slug, a name or a TVL`);
  }
  return {
    slug: p.slug,
    name: p.name,
    category: typeof p.category === 'string' ? p.category : null,
    chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
    tvl_usd: p.tvl_usd,
    change_7d: optionalNumber(p.change_7d),
    mcap_usd: optionalNumber(p.mcap_usd),
    listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
    gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
    symbol: typeof p.symbol === 'string' ? p.symbol : null,
  };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): SnapshotDoc {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  const doc = checkSnapshotShape(raw);
  const protocols = (doc.protocols as unknown[]).map((v, i) => coerceProtocol(v, i));
  return {
    as_of: doc.as_of as string,
    source: doc.source as string,
    floor_usd: doc.floor_usd as number,
    protocols,
    watchlist: doc.watchlist as string[],
  };
}

/**
 * Why a board is not one the gate will take, or null: coverage, ranks,
 * order, one shared implied value, and farm steps. Each check names the
 * first problem it finds, so a failing board fails loudly and specifically.
 */
export function boardIssue(board: BoardEntry[], snapshot: SnapshotDoc): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) {
    return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  }
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) {
    if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  }
  for (let i = 1; i < board.length; i++) {
    if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) {
      return `row ${i + 1} outranks row ${i} on implied value`;
    }
  }
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) {
      if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    }
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) {
      return `${r.slug} has implied value ${r.implied_value_usd}`;
    }
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: DashboardData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
