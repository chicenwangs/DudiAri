// Quick add parser (FR-Q1..Q3c, TECHNICAL §8, rev 2026-11-06b "planner first").
// PURE: client preview + server (truth) use the same code. Never throws; problems[] only shown on Enter.
//
// Any order:  title  day  time  [/type]  [/calendar | /both]
// · No destination = PLANNER ONLY (a time block, keeps the month calendar clean). Needs a time.
// · /calendar = calendar item only (big events, time optional). /both = calendar item + linked planner block.
// · Options start with `/`; unknown `/x` = problem. `#x` is just part of the title.
// · Days, times and their little words (on, at, by, from) need no prefix. LAST day wins, LAST time wins.
// · Day words tolerate common typos (tommorow, wensday, febuary …) and punctuation (tomorrow, / fri.).
// · Planner times snap to 15 min; single time = ctx.blockMin (60); end <= start = crosses midnight.
// · v2: types, default destination, block length and date order come from ctx (user prefs).
//   Missing ctx fields = v1.1.0 behaviour.
// Split by topic in ./quickadd/; import from here.
export * from './quickadd/types';
export { TARGET_WORDS } from './quickadd/words';
export { clip, parseQuickAdd } from './quickadd/parse';
export * from './quickadd/palette';
