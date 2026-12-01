# Check the `about` row's fields

- **Goal:** the care base keeps the optional `about` row (weight, height) for
  a future use such as a rough daily protein goal, but accepts only sensible
  numbers in it.
- **Tier:** T3 (tightens a rule in the approved wire protocol,
  proposals/2026-11-28-wire-protocol.md section 4).
- **Status:** approved by Tim 2026-11-30 (PR #94). He chose to keep the row
  and check it, rather than remove it.

## Today

The wire protocol lists `about` = `{ weightKg?, heightCm?, updatedAt, v: 1, sig }`,
an optional singleton for owners and helpers. Nothing writes or reads it yet.
`src/careWire.js` accepts it from any member with only the LWW check, so a
helper could put text, objects or huge values in `weightKg` and `heightCm`.

## Proposal

`src/careWire.js`, rule for `about` (owner and helper roles, as now):

- `weightKg`, if present, is a finite number above 0 and at most 1000 (a
  hamster to a horse, since pets and children have profiles too).
- `heightCm`, if present, is a finite number above 0 and at most 300.
- A tombstone (`deleted: true`) needs neither.
- Other fields are left alone, as in the other rows, so a later build can add
  one without older builds refusing the row.

The wire protocol gets a dated note in section 4 with these limits.

Tests in `test/careWire.test.js`: a row with good values is accepted for owner
and helper; a string, a negative number, zero, `Infinity`, `NaN` and values
over the limits are refused; a non-member is refused; a tombstone is
accepted.

## Compat

Nothing is released and no build ever wrote the row, so no care base holds one.

## Rollback

Revert. Nothing stored changes.
