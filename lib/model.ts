interface Protocol {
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

interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

type RiskLevel = 'low' | 'medium' | 'high';

interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  risk_level: RiskLevel;
  risk_signals: string[];
  farm_steps: string[];
}

interface FarmStep {
  action: string;
  cost: string;
  time: string;
}

const MODEL = {
  category_min: 0.025,
  category_max: 1.75,
  growth_floor_pct: -60,
  growth_cap_pct: 120,
  growth_weight: 0.45,
  maturity_min: 0.84,
  maturity_max: 1.20,
  maturity_cap_days: 1460,
  unknown_age_multiplier: 1,
  breadth_per_extra_chain: 0.0225,
  breadth_max_bonus: 0.18,
};

const FORMULA = 'TVL × category market-cap/TVL median × 7-day growth factor × listing-age factor × chain-breadth factor';
const DAY_MS = 86_400_000;
const MAX_VALUE = 100_000_000_000_000;

const optionalNumber = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null;
const optionalString = (value: unknown) => typeof value === 'string' && value.trim() ? value : null;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const bySlug = (a: { slug: string }, b: { slug: string }) => a.slug < b.slug ? -1 : Number(a.slug > b.slug);

export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text);
  if (!raw || typeof raw.as_of !== 'string' || !Number.isFinite(Date.parse(raw.as_of)) ||
      typeof raw.source !== 'string' || !Number.isSafeInteger(raw.floor_usd) || raw.floor_usd <= 0 ||
      !Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist) ||
      raw.watchlist.some((slug: unknown) => typeof slug !== 'string')) {
    throw new Error('Snapshot requires a date, source, TVL floor, protocols and a watchlist.');
  }

  const slugs = new Set<string>();
  const protocols = raw.protocols.map((p: Record<string, unknown>, index: number): Protocol => {
    if (!p || typeof p.slug !== 'string' || !/^\S{1,128}$/.test(p.slug) || slugs.has(p.slug) ||
        typeof p.name !== 'string' || !p.name.trim() || typeof p.tvl_usd !== 'number' ||
        !Number.isSafeInteger(p.tvl_usd) || p.tvl_usd <= 0) {
      throw new Error(`Invalid or duplicate protocol at snapshot index ${index}.`);
    }

    slugs.add(p.slug);
    const chains = Array.isArray(p.chains) ? p.chains.map(optionalString).filter((chain): chain is string => chain !== null) : [];
    return {
      slug: p.slug,
      name: p.name,
      category: optionalString(p.category),
      chains: [...new Set(chains)],
      tvl_usd: p.tvl_usd,
      change_7d: optionalNumber(p.change_7d),
      mcap_usd: optionalNumber(p.mcap_usd),
      listed_at: optionalString(p.listed_at),
      gecko_id: optionalString(p.gecko_id),
      symbol: optionalString(p.symbol),
    };
  });
  return { as_of: raw.as_of, source: raw.source, floor_usd: raw.floor_usd, protocols, watchlist: raw.watchlist };
}

function recordsNoToken(protocol: Protocol) {
  return protocol.gecko_id === null && protocol.symbol === null;
}

function listingAge(listedAt: string | null, asOf: string) {
  if (listedAt === null) return null;
  const elapsed = Date.parse(asOf) - Date.parse(listedAt);
  return Number.isFinite(elapsed) ? Math.max(0, Math.floor(elapsed / DAY_MS)) : null;
}

function median(values: number[]) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
}

function categoryReferences(live: Protocol[]) {
  const global: number[] = [];
  const groups = new Map<string | null, number[]>();
  for (const protocol of live) {
    if (protocol.mcap_usd === null || protocol.mcap_usd <= 0) continue;
    const ratio = protocol.mcap_usd / protocol.tvl_usd;
    global.push(ratio);
    const group = groups.get(protocol.category) ?? [];
    group.push(ratio);
    groups.set(protocol.category, group);
  }
  // The neutral 1× reference is only used if an entire snapshot lacks positive market caps.
  const globalMedian = median(global) ?? 1;
  const categories = new Map([...groups].map(([category, ratios]) => [category, {
    median: median(ratios)!, count: ratios.length,
  }]));
  return { categories, globalMedian, globalCount: global.length };
}

function score(protocol: Protocol, asOf: string, references: ReturnType<typeof categoryReferences>) {
  const age = listingAge(protocol.listed_at, asOf);
  const reference = references.categories.get(protocol.category);
  const rawMultiple = reference?.median ?? references.globalMedian;
  const category = clamp(rawMultiple, MODEL.category_min, MODEL.category_max);
  const growthInput = clamp(protocol.change_7d ?? 0, MODEL.growth_floor_pct, MODEL.growth_cap_pct);
  const growth = 1 + growthInput / 100 * MODEL.growth_weight;
  const maturity = age === null ? MODEL.unknown_age_multiplier : MODEL.maturity_min +
    (MODEL.maturity_max - MODEL.maturity_min) * Math.min(age / MODEL.maturity_cap_days, 1);
  const breadth = 1 + Math.min(MODEL.breadth_max_bonus, Math.max(0, protocol.chains.length - 1) * MODEL.breadth_per_extra_chain);

  return {
    age_days: age,
    raw_value_usd: protocol.tvl_usd * category * growth * maturity * breadth,
    category_multiple: category,
    growth_multiplier: growth,
    maturity_multiplier: maturity,
    breadth_multiplier: breadth,
    model_inputs: {
      category_median: rawMultiple,
      category_comparables: reference?.count ?? 0,
      global_comparables: references.globalCount,
      growth_pct_used: growthInput,
    },
  };
}

function riskFor(protocol: Protocol, age: number | null) {
  const signals: string[] = [];
  const chains = protocol.chains.length;
  const large = protocol.tvl_usd >= 250_000_000;
  const veryLarge = protocol.tvl_usd >= 1_000_000_000;
  const fastDecline = protocol.change_7d !== null && protocol.change_7d <= -20;

  if (fastDecline) signals.push('TVL fell 20% or more in 7 days');
  if (chains > 0 && chains <= 2 && large) signals.push('At least $250M TVL across at most two chains');
  if (age !== null && age < 90) signals.push('Tracked for fewer than 90 days');
  if (veryLarge) signals.push('At least $1B TVL and records no token');
  if (chains === 1) signals.push('Single-chain concentration');
  if (!fastDecline && protocol.change_7d !== null && protocol.change_7d < 0) signals.push('TVL declined over 7 days');

  const level: RiskLevel = fastDecline || signals.length >= 3 ? 'high' : signals.length ? 'medium' : 'low';
  return { risk_level: level, risk_signals: signals.slice(0, 3) };
}

interface FarmRoute {
  position: string;
  enter: string;
  verify: string;
  exit: string;
}

function farmRoute(category: string): FarmRoute {
  if (/bridge/i.test(category)) return {
    position: 'bridge transfer',
    enter: 'Send the quoted asset to the supported destination. Check the receive amount and record the source transaction.',
    verify: 'Claim the transfer if required, then use part of the received funds in a supported app on the destination chain.',
    exit: 'Withdraw from the destination app and quote the reverse bridge route before returning the asset.',
  };
  if (/dex|liquidity manager/i.test(category)) return {
    position: 'liquidity position',
    enter: 'Split the budget between the two assets in the most liquid pool you can fund. Where ranges apply, quote a wide range and check price impact.',
    verify: 'Confirm your LP shares in the pool. If a quest lists a gauge, verify that this pool’s LP shares qualify before staking them.',
    exit: 'Unstake the LP shares if they are in a gauge, then remove both assets from the pool.',
  };
  if (/lending/i.test(category)) return {
    position: 'lending deposit',
    enter: 'Supply a supported stablecoin to an active lending market. Check the supply cap and leave borrowing off.',
    verify: 'Confirm your supply balance and the market’s available withdrawal liquidity in the app.',
    exit: 'Withdraw the stablecoin from the supply market and reconcile principal and accrued interest.',
  };
  if (/cdp|collateral/i.test(category)) return {
    position: 'collateral position',
    enter: 'Choose an accepted collateral asset and check the liquidation threshold. Use a deposit-only route if the app supports it.',
    verify: 'Confirm the recorded collateral and any debt balance. If deposit-only use is unavailable, skip the position.',
    exit: 'Repay any open debt before releasing collateral. Check the final debt balance and receipt.',
  };
  if (category === 'RWA') return {
    position: 'real-world asset position',
    enter: 'Quote a subscription with the product’s accepted settlement asset. Check eligibility, purchase minimum and the redemption schedule before ordering.',
    verify: 'Check the receipt or redemption balance and log the earliest day you can request proceeds.',
    exit: 'Request redemption, record the quote and check when proceeds settle.',
  };
  if (/derivatives|basis trading|options vault/i.test(category)) return {
    position: 'derivatives venue balance',
    enter: 'Fund an available margin account with supported collateral. Use idle collateral or a documented unleveraged product.',
    verify: 'Check the app’s collateral and available-to-withdraw balances. Confirm whether the documented activity requires an open trade.',
    exit: 'Close any open exposure before withdrawing idle collateral. Reconcile the venue fees.',
  };
  if (/risk curators|allocator/i.test(category)) return {
    position: 'curated vault deposit',
    enter: 'Find an active vault attributed to this curator in the linked venue. Compare its asset, deposit cap and market allocations before supplying.',
    verify: 'Record your vault shares and a withdrawal preview in the venue. Check how much of the underlying asset is currently available to withdraw.',
    exit: 'Redeem the vault shares at the venue. If the vault queues redemptions, check the claim status before withdrawing.',
  };
  if (/yield|farm|cedefi|wrapper/i.test(category)) return {
    position: 'vault deposit',
    enter: 'Choose an active vault and deposit its accepted asset. Compare share price, deposit cap and withdrawal terms in the app.',
    verify: 'Record the share balance and a withdrawal preview. Check whether the vault uses an asynchronous redemption queue.',
    exit: 'Redeem vault shares and claim the underlying asset when the withdrawal clears.',
  };
  if (/staking|restaked|anchor btc|decentralized btc/i.test(category)) return {
    position: 'staking or receipt position',
    enter: 'Check the minimum and unbonding period. Commit the supported native or receipt asset only if the budget clears that minimum.',
    verify: 'Confirm the stake or receipt balance and record the stated unlock condition.',
    exit: 'Request unstaking or redemption, then claim the underlying asset after the documented cooldown.',
  };
  if (/chain|payments/i.test(category)) return {
    position: 'payment or transfer activity',
    enter: 'Quote a supported transfer using an address you control. Start with the smallest supported amount within the budget.',
    verify: 'Check that the destination received the transfer and save its transaction ID.',
    exit: 'Withdraw the remaining balance using a supported return route and reconcile both transfer receipts.',
  };
  if (category === 'CEX') return {
    position: 'spot account balance',
    enter: 'Check account eligibility, the deposit network and the withdrawal minimum. Fund only a small spot balance if permitted.',
    verify: 'Match the credited deposit with its transfer ID. Check whether documented activity counts deposits or requires a spot trade.',
    exit: 'Quote a withdrawal on the same network, then reconcile the received balance and the exchange fee.',
  };
  if (category === 'Prediction Market') return {
    position: 'prediction-market balance',
    enter: 'Check local eligibility, the collateral asset and order minimum. Keep funds in available collateral unless a published activity warrants an order.',
    verify: 'Check available collateral and whether open orders reserve funds. Record the venue’s settlement rules if you placed an order.',
    exit: 'Cancel unfilled orders, close any tradable positions and withdraw the available collateral.',
  };
  if (category === 'Insurance') return {
    position: 'cover quote or underwriting deposit',
    enter: 'Quote cover for an eligible position. If the app offers an underwriting pool, check its capital minimum, lockup and claims exposure before supplying.',
    verify: 'Record the cover terms or pool shares and the unlock date, depending on the action completed.',
    exit: 'Claim any redeemable underwriting balance after the lockup. For cover alone, review expiration terms; premiums may be spent.',
  };
  if (category === 'Indexes') return {
    position: 'index receipt',
    enter: 'Quote the smallest index mint or buy using a supported asset. Check the tracked basket, issuance fees and available liquidity.',
    verify: 'Record index units credited and compare the sell or redemption quote with the original cost.',
    exit: 'Redeem the index units or sell through a documented venue, then reconcile the underlying proceeds.',
  };
  if (category === 'Governance Incentives') return {
    position: 'incentive deposit',
    enter: 'Pick an active program with published eligibility and a supported deposit asset. Check its epoch close and lockup before funding.',
    verify: 'Check the eligible balance and the program’s epoch receipt. Record the claim terms for any published incentives.',
    exit: 'Claim a published incentive if available, then withdraw any unlocked principal.',
  };
  return {
    position: `${category.toLowerCase()} activity`,
    enter: 'Find the smallest documented deposit or transfer. Check the supported asset, minimum and withdrawal route before testing it.',
    verify: 'Confirm the receipt in the app and write down the available withdrawal balance.',
    exit: 'Use the documented withdrawal path and compare the receipt with the app’s quote.',
  };
}

function networkBudget(chain: string) {
  if (chain === 'Ethereum') return { fee: '$2–$12', minutes: '5–15 min' };
  if (chain === 'Bitcoin') return { fee: '$1–$8', minutes: '15–60 min' };
  if (['Solana', 'Base', 'Arbitrum', 'Optimism', 'Stellar', 'Polygon', 'Sui', 'Algorand'].includes(chain)) {
    return { fee: '$0.05–$1', minutes: '2–5 min' };
  }
  return { fee: '$0.10–$3', minutes: '3–10 min' };
}

function farmPlan(protocol: Protocol, age: number | null): FarmStep[] {
  const { name, tvl_usd: tvl } = protocol;
  const chain = protocol.chains[0] ?? 'the documented chain';
  const route = farmRoute(protocol.category ?? 'protocol');
  const capital = tvl >= 1e9 ? 250 : tvl >= 250e6 ? 150 : tvl >= 50e6 ? 100 : 50;
  const days = age === null ? 21 : age < 90 ? 35 : age < 365 ? 28 : 14;
  const { fee, minutes } = networkBudget(chain);
  const bridge = /bridge/i.test(protocol.category ?? '');
  const windowAction = bridge
    ? 'Keep the destination app position or transfer receipt available'
    : 'Keep the position open or retain the activity receipt if there is no balance to hold';

  return [
    {
      action: `Check ${name}’s own docs and app for points or quests tied to a ${route.position} on ${chain}. Note the accepted asset, minimum, supported route and any published dates.`,
      cost: '$0',
      time: '5–10 min',
    },
    {
      action: `Budget up to $${capital} for a ${route.position} through ${name} on ${chain}. ${route.enter}`,
      cost: `$${capital} capital budget + ~${fee} gas for the entry transaction`,
      time: minutes,
    },
    {
      action: `Verify your ${route.position} through ${name} on ${chain}. ${route.verify}`,
      cost: bridge ? 'Existing funds + gas on the destination chain (check wallet quote)' : '$0 for the balance check',
      time: bridge ? '10–30 min after delivery' : '5–10 min',
    },
    {
      action: `${windowAction} through any announced snapshot window for ${name} on ${chain}. If no window is published, review the ${route.position} after ${days} days and save its transaction IDs.`,
      cost: 'No additional capital or gas for monitoring',
      time: `${days} days to review, ~5 min per check`,
    },
    {
      action: `Check gas and exit terms for the ${route.position} through ${name} on ${chain}. ${route.exit}`,
      cost: `~${fee} gas per transaction on ${chain}, plus any quoted route fees`,
      time: `~${minutes} to submit and confirm on ${chain}, plus any settlement or cooldown`,
    },
  ];
}

function rankRows(snapshot: Snapshot, preToken: Protocol[], live: Protocol[]) {
  const watchlist = new Set(snapshot.watchlist);
  const references = categoryReferences(live);
  const ranked = preToken
    .filter(p => watchlist.has(p.slug) || p.tvl_usd < snapshot.floor_usd)
    .map(p => ({ protocol: p, score: score(p, snapshot.as_of, references), watchlist: watchlist.has(p.slug) }))
    .sort((a, b) => b.score.raw_value_usd - a.score.raw_value_usd || bySlug(a.protocol, b.protocol));

  let earlyRemaining = 160;
  let previous = MAX_VALUE + 1;
  const selected = ranked.filter(row => {
    if (row.watchlist) return true;
    if (earlyRemaining === 0) return false;
    earlyRemaining--;
    return true;
  });
  return selected.map((row, index) => {
    const { slug, name, category, chains, tvl_usd, change_7d, listed_at } = row.protocol;
    const roundedValue = Math.max(1, Math.round(row.score.raw_value_usd));
    // Share the deterministic order with the board even when dollar rounding creates a tie.
    const value = Math.min(roundedValue, previous - 1);
    previous = value;
    return {
      slug, name, category, chains, tvl_usd, change_7d, listed_at,
      ...row.score,
      rank: index + 1,
      watchlist: row.watchlist,
      implied_value_usd: value,
      ...riskFor(row.protocol, row.score.age_days),
      farm_steps: farmPlan(row.protocol, row.score.age_days),
    };
  });
}

export function buildRadar(snapshot: Snapshot) {
  const preToken = snapshot.protocols.filter(recordsNoToken);
  const live = snapshot.protocols.filter(p => !recordsNoToken(p));
  const rows = rankRows(snapshot, preToken, live);
  const board: BoardRow[] = rows.map(row => ({
    slug: row.slug,
    name: row.name,
    rank: row.rank,
    implied_value_usd: row.implied_value_usd,
    risk_level: row.risk_level,
    risk_signals: row.risk_signals,
    farm_steps: row.farm_steps.map(step => `${step.action} Cost: ${step.cost}. Time: ${step.time}.`),
  }));
  const referenceRows = live
    .filter(p => p.mcap_usd !== null && p.mcap_usd > 0)
    .sort((a, b) => b.mcap_usd! - a.mcap_usd! || bySlug(a, b))
    .slice(0, 24)
    .map(({ slug, name, category, chains, tvl_usd, change_7d, mcap_usd, listed_at, symbol }) => ({
      slug, name, category, chains, tvl_usd, change_7d, mcap_usd, symbol,
      age_days: listingAge(listed_at, snapshot.as_of),
    }));
  const covered = rows.filter(row => row.watchlist).length;
  return {
    board,
    radar: {
      as_of: snapshot.as_of,
      floor_usd: snapshot.floor_usd,
      formula: FORMULA,
      model: MODEL,
      protocol_count: snapshot.protocols.length,
      pre_token_count: preToken.length,
      watchlist_size: snapshot.watchlist.length,
      watchlist_covered: covered,
      board_size: board.length,
      early_size: board.length - covered,
      live_size: referenceRows.length,
      median_implied_value_usd: median(rows.map(row => row.implied_value_usd)),
      rows,
      live: referenceRows,
    },
  };
}

export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (!Array.isArray(board) || board.length < 100 || board.length > 4000) return 'the board must hold 100–4000 rows';
  const universe = new Set(snapshot.protocols.map(p => p.slug));
  const slugs = new Set<string>();
  for (const row of board) {
    if (!row || typeof row.slug !== 'string' || !/^\S{1,128}$/.test(row.slug) || !universe.has(row.slug) || slugs.has(row.slug)) {
      return `invalid or duplicate snapshot slug: ${row?.slug}`;
    }
    slugs.add(row.slug);
    if (typeof row.name !== 'string' || !row.name.trim()) return `${row.slug} needs a protocol name`;
    if (!Number.isSafeInteger(row.rank) || row.rank < 1 || row.rank > board.length) return `${row.slug} has an invalid rank`;
    if (!Number.isSafeInteger(row.implied_value_usd) || row.implied_value_usd < 1 || row.implied_value_usd > MAX_VALUE) {
      return `${row.slug} has an invalid implied value`;
    }
    if (!Array.isArray(row.farm_steps) || row.farm_steps.length !== 5 ||
        [...row.farm_steps].some(step => typeof step !== 'string' || step.trim().length < 20 || step.trim().length > 600)) {
      return `${row.slug} needs five farm steps of 20–600 characters each`;
    }
  }

  const missing = snapshot.watchlist.find(slug => !slugs.has(slug));
  if (missing) return `the board misses watchlist slug ${missing}`;
  const ordered = [...board].sort((a, b) => a.rank - b.rank);
  for (const [index, row] of ordered.entries()) {
    if (row.rank !== index + 1) return `rank ${index + 1} must appear exactly once`;
    if (index && row.implied_value_usd > ordered[index - 1].implied_value_usd) {
      return `implied value rises at rank ${row.rank}`;
    }
  }
  if (ordered[0].implied_value_usd === ordered.at(-1)!.implied_value_usd) return 'all implied values are equal';
  return null;
}

export function dataScript(radar: ReturnType<typeof buildRadar>['radar']): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
