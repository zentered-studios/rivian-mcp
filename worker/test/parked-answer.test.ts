import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AwakeBucket, LockBucket, ParkedBucket, ParkedEnergy } from '../src/parked.ts'
import { describeParked, MIN_TEXT_HOURS, parkedAnswer } from '../src/parked-answer.ts'

const DAY = 24 * 3_600_000

/** A bucket with a rate: overhead while charging, drain while not. */
function rated(
  lock: LockBucket,
  charging: boolean,
  kw: number,
  errorKw: number,
  packHours: number,
  powerHours: ParkedBucket['powerHours'] = { unknown: packHours },
): ParkedBucket {
  return {
    lock,
    charging,
    hours: packHours,
    powerHours,
    deliveredKwh: charging ? 1.25 * packHours : null,
    packKwh: charging ? (1.25 - kw) * packHours : -kw * packHours,
    packHours,
    deliveredKw: charging ? 1.25 : null,
    packKw: charging ? 1.25 - kw : -kw,
    overheadKw: charging ? kw : null,
    drainKw: charging ? null : kw,
    packErrorKw: errorKw,
    jumpKwh: 0,
  }
}

/** A bucket with too little battery coverage for a rate. */
function unrated(
  lock: LockBucket,
  charging: boolean,
  hours: number,
  packHours: number,
  powerHours: ParkedBucket['powerHours'] = { unknown: hours },
): ParkedBucket {
  return {
    lock,
    charging,
    hours,
    powerHours,
    deliveredKwh: charging ? 0.1 : null,
    packKwh: 0,
    packHours,
    deliveredKw: null,
    packKw: null,
    overheadKw: null,
    drainKw: null,
    packErrorKw: null,
    jumpKwh: 0,
  }
}

function awake(
  state: AwakeBucket['state'],
  charging: boolean,
  kw: number,
  errorKw: number,
  packHours: number,
): AwakeBucket {
  const { lock: _, powerHours: __, ...rates } = rated('unknown', charging, kw, errorKw, packHours)
  return { ...rates, state }
}

function energy(
  buckets: ParkedBucket[],
  awakeBuckets: AwakeBucket[] = [],
  lockEvents = 6,
): ParkedEnergy {
  return {
    from: 0,
    to: 30 * DAY,
    place: null,
    places: [],
    parkedHours: buckets.reduce((sum, b) => sum + b.hours, 0),
    excludedHours: 0,
    unrecorded: [],
    unrecordedHours: 0,
    lockEvents,
    buckets,
    awakeBuckets,
    stretchErrorKwh: 0.14,
  }
}

const text = (e: ParkedEnergy) => parkedAnswer(e).lines.join('\n')

test('locked against unlocked while charging: a measurable difference with kWh per 12 h and day', () => {
  const answer = parkedAnswer(
    energy([rated('locked', true, 0.21, 0.012, 6), rated('unlocked', true, 0.31, 0.015, 18.3)]),
  )
  assert.equal(answer.status, 'compared')
  assert.deepEqual(answer.comparisons, [
    {
      charging: true,
      metric: 'overhead',
      kind: 'lock',
      locked: { kw: 0.21, errorKw: 0.012, hours: 6 },
      unlocked: { kw: 0.31, errorKw: 0.015, hours: 18.3 },
      baseline: null,
      difference: {
        kw: 0.1,
        errorKw: 0.019,
        measurable: true,
        kwhPer12h: 1.2,
        kwhPerDay: 2.4,
      },
      moreHours: null,
    },
  ])
  const lines = answer.lines.join('\n')
  assert.match(
    lines,
    /^Answer\nCharging: unlocked uses 0\.100 kW \+\/- 0\.019 kW more than locked, 1\.20 kWh per 12 h, 2\.40 kWh per day\./,
  )
  assert.match(
    lines,
    /Overhead \(charger energy that does not reach the pack\): locked 0\.210 kW \+\/- 0\.012 kW over 6\.0 h, unlocked 0\.310 kW \+\/- 0\.015 kW over 18\.3 h\./,
  )
})

test('a difference inside the bound says so and how many hours would tighten it', () => {
  const answer = parkedAnswer(
    energy([rated('locked', false, 0.052, 0.022, 27), rated('unlocked', false, 0.06, 0.02, 6)]),
  )
  const [c] = answer.comparisons
  assert.deepEqual(c.difference, {
    kw: 0.008,
    errorKw: 0.03,
    measurable: false,
    kwhPer12h: 0.1,
    kwhPerDay: 0.19,
  })
  // The difference is under half the bound, so the target is half the bound, 0.015 kW. One more
  // stretch per side, root sum of squares: 0.0152 at 19 h, 0.0148 at 20 h.
  assert.deepEqual(c.moreHours, { hours: 20, boundKw: 0.015 })
  assert.match(
    text(
      energy([rated('locked', false, 0.052, 0.022, 27), rated('unlocked', false, 0.06, 0.02, 6)]),
    ),
    /Not charging: no measurable difference yet\. Unlocked minus locked is 0\.008 kW, within \+\/- 0\.030 kW\.\n {2}Drain \(energy leaving the pack\): locked 0\.052 kW \+\/- 0\.022 kW over 27\.0 h, unlocked 0\.060 kW \+\/- 0\.020 kW over 6\.0 h\.\n {2}About 20 h more on each side, each in one unbroken stretch, would bring the bound to 0\.015 kW\.[\s\S]*\n"\+\/-" is a range of about 95 % for the vehicle's charge estimate and its rounding\. It does not cover pack capacity, temperature or wall losses\.$/,
  )
})

test('a difference over half the bound sets the target at the difference', () => {
  const answer = parkedAnswer(
    energy([rated('locked', false, 0.03, 0.022, 27), rated('unlocked', false, 0.06, 0.02, 6)]),
  )
  assert.equal(answer.comparisons[0].moreHours?.boundKw, 0.03)
})

test('locked using more than unlocked is worded that way round', () => {
  const lines = text(
    energy([rated('locked', true, 0.4, 0.01, 10), rated('unlocked', true, 0.2, 0.01, 10)]),
  )
  assert.match(
    lines,
    /Charging: locked uses 0\.200 kW \+\/- 0\.014 kW more than unlocked, 2\.40 kWh per 12 h, 4\.80 kWh per day\./,
  )
})

test('only unlocked rated: compared against time with no lock record, never against locked', () => {
  // The owner's numbers, 2026-11-14 to 2026-12-13.
  const answer = parkedAnswer(
    energy([
      unrated('locked', false, 0.02, 0, { go: 0.02 }),
      unrated('unlocked', false, 0.08, 0, { ready: 0.07, go: 0.01 }),
      rated('unlocked', true, 0.314, 0.015, 18.3, { ready: 18.3 }),
      rated('unknown', false, 0.028, 0.031, 49.6),
      rated('unknown', true, 0.225, 0.014, 325.1),
    ]),
  )
  assert.equal(answer.status, 'baseline')
  const charging = answer.comparisons.find((c) => c.charging)
  assert.equal(charging?.kind, 'baseline')
  assert.deepEqual(charging?.baseline, { kw: 0.225, errorKw: 0.014, hours: 325.1 })
  assert.deepEqual(charging?.difference, {
    kw: 0.089,
    errorKw: 0.021,
    measurable: true,
    kwhPer12h: 1.07,
    kwhPerDay: 2.14,
  })
  assert.deepEqual(answer.missing, [
    { lock: 'locked', charging: true, hours: 0, neededHours: 2 },
    { lock: 'locked', charging: false, hours: 0, neededHours: 2 },
    { lock: 'unlocked', charging: false, hours: 0, neededHours: 2 },
  ])
  const lines = answer.lines.join('\n')
  assert.match(
    lines,
    /^Answer\nNo locked-against-unlocked answer yet: only unlocked has 2 h covered by battery samples, while charging\./,
  )
  assert.match(
    lines,
    /Charging: unlocked uses 0\.089 kW \+\/- 0\.021 kW more than the baseline, 1\.07 kWh per 12 h, 2\.14 kWh per day\. This is not a locked-against-unlocked result\./,
  )
  assert.match(
    lines,
    /Baseline 0\.225 kW \+\/- 0\.014 kW over 325\.1 h: no lock record, so this mixes locked and unlocked\./,
  )
  assert.match(
    lines,
    /Missing for a locked-against-unlocked answer:\n {2}Locked while charging: 0\.0 h covered by battery samples, 2 h needed\.\n {2}Locked while not charging: 0\.0 h covered by battery samples, 2 h needed\.\n {2}Unlocked while not charging: 0\.0 h covered by battery samples, 2 h needed\./,
  )
  assert.doesNotMatch(lines, /than locked|than unlocked/)
})

test('only one side rated and no baseline rate says there is no baseline', () => {
  const lines = text(energy([rated('locked', false, 0.05, 0.01, 12)]))
  assert.match(
    lines,
    /Not charging: only locked has a rate, drain 0\.050 kW \+\/- 0\.010 kW over 12\.0 h\. No baseline: time with no lock record has no rate while not charging either\./,
  )
})

test('neither side rated: no answer, the numbers missing and what to do', () => {
  const answer = parkedAnswer(
    energy([unrated('locked', false, 1.5, 1.5), rated('unknown', true, 0.225, 0.014, 300)]),
  )
  assert.equal(answer.status, 'none')
  assert.deepEqual(answer.comparisons, [])
  assert.equal(answer.missing.length, 4)
  const lines = answer.lines.join('\n')
  assert.match(
    lines,
    /^Answer\nNo answer yet: locked and unlocked each need 2 h covered by battery samples in the same charging state\./,
  )
  assert.match(lines, /Locked while not charging: 1\.5 h covered by battery samples, 2 h needed\./)
  assert.match(
    lines,
    /Keep the recorder running\. If lock changes stay absent, check Lock recording in recorder_status\./,
  )
})

test('no lock events at all says lock state is not recorded yet', () => {
  const lines = text(energy([rated('unknown', false, 0.03, 0.01, 40)], [], 0))
  assert.match(
    lines,
    /^Answer\nNo lock state recorded for this period yet\. Lock changes are stored only since lock recording was added; earlier time counts as unknown\.\nKeep the recorder running\./,
  )
  assert.doesNotMatch(lines, /Missing for/)
})

test('awake shares per lock state and awake against asleep rates', () => {
  const answer = parkedAnswer(
    energy(
      [
        rated('locked', true, 0.2, 0.01, 19, { sleep: 18, ready: 1 }),
        rated('unlocked', true, 0.31, 0.015, 18.3, { ready: 18.3 }),
      ],
      [awake('awake', true, 0.305, 0.014, 19.3), awake('asleep', true, 0.2, 0.01, 18)],
    ),
  )
  assert.deepEqual(answer.shares, [
    { lock: 'locked', hours: 19, percent: { sleep: 94.7, ready: 5.3 } },
    { lock: 'unlocked', hours: 18.3, percent: { ready: 100 } },
  ])
  assert.deepEqual(answer.awake, [
    {
      charging: true,
      metric: 'overhead',
      awake: { kw: 0.305, errorKw: 0.014, hours: 19.3 },
      asleep: { kw: 0.2, errorKw: 0.01, hours: 18 },
      difference: {
        kw: 0.105,
        errorKw: 0.017,
        measurable: true,
        kwhPer12h: 1.26,
        kwhPerDay: 2.52,
      },
    },
  ])
  const lines = answer.lines.join('\n')
  assert.match(
    lines,
    /Awake or asleep: locked time was 95 % asleep \(sleep or standby\), 5 % awake \(ready or go\)\. Unlocked time was 100 % awake\./,
  )
  assert.match(
    lines,
    /\n {2}Charging: awake uses 0\.105 kW \+\/- 0\.017 kW more than asleep, 1\.26 kWh per 12 h, 2\.52 kWh per day\./,
  )
})

test('a lock state with under 2 h parked is too little to describe', () => {
  const lines = text(
    energy(
      [
        unrated('locked', false, 0.02, 0, { go: 0.02 }),
        rated('unlocked', true, 0.314, 0.015, 18.3, { ready: 18.3 }),
      ],
      [awake('awake', true, 0.314, 0.015, 18.3)],
    ),
  )
  assert.match(
    lines,
    /Awake or asleep: unlocked time was 100 % awake \(ready or go\)\. Locked time: 0\.0 h parked, too little to say\./,
  )
  assert.match(
    lines,
    /\n {2}Charging: awake overhead 0\.314 kW \+\/- 0\.015 kW over 18\.3 h\. Asleep: 0\.0 h covered by battery samples, 2 h needed\./,
  )
})

test('the side without an awake or asleep rate shows its covered hours', () => {
  const short = awake('asleep', false, 0, 0, 1.5)
  const lines = text(
    energy(
      [rated('locked', false, 0.03, 0.01, 30, { sleep: 28.5, ready: 1.5 })],
      [awake('awake', false, 0.08, 0.02, 28), { ...short, drainKw: null, packErrorKw: null }],
    ),
  )
  assert.match(
    lines,
    /\n {2}Not charging: awake drain 0\.080 kW \+\/- 0\.020 kW over 28\.0 h\. Asleep: 1\.5 h covered by battery samples, 2 h needed\./,
  )
})

test('the details fold buckets under 0.1 h into one line and drop 0.0 h power entries', () => {
  assert.equal(MIN_TEXT_HOURS, 0.1)
  const e = energy([
    unrated('locked', false, 0.02, 0, { go: 0.02 }),
    unrated('unlocked', false, 0.08, 0, { ready: 0.07, go: 0.01 }),
    rated('unlocked', true, 0.314, 0.015, 18.3, { ready: 18.29, go: 0.01 }),
    rated('unknown', false, 0.028, 0.031, 49.6, { ready: 0.04, unknown: 49.56 }),
  ])
  const text = describeParked(e, () => null)
  const details = text.slice(text.indexOf('Details by lock state and charging:'))
  assert.doesNotMatch(details, /^(Locked|Unlocked), not charging:/m)
  assert.match(details, /^Unlocked, charging: 18\.3 h \(power: ready 18\.3 h\)$/m)
  assert.match(details, /^Unknown lock state, not charging: 49\.6 h \(power: unknown 49\.6 h\)$/m)
  assert.match(
    details,
    /\nUnder 0\.1 h each, not listed: locked, not charging 0\.02 h; unlocked, not charging 0\.08 h\.\n/,
  )
  // The structured buckets keep them.
  assert.equal(e.buckets.length, 4)
})
