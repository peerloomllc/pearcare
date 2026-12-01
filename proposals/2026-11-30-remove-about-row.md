# Remove the unused `about` row

- **Goal:** the care base accepts only rows the app uses. Weight and height
  are health data PearCare never asks for, so it should not accept them.
- **Tier:** T3 (removes a row from the approved wire protocol,
  proposals/2026-11-28-wire-protocol.md section 4).
- **Status:** draft, waiting for Tim.

## Today

The wire protocol lists `about` = `{ weightKg?, heightCm?, updatedAt, v: 1, sig }`,
an optional singleton for owners and helpers. PLAN.md says weight and height
belong in the app "only if the app uses them, for example for a rough daily
protein goal". Nothing writes or reads the row:

- `src/careWire.js` accepts it from any member with only the LWW check, so its
  fields are never checked. A helper could put anything of any size in it.
- `src/moveWire.js` (`copies`), `src/careMove.js` (two places) and
  `src/ownDevices.js` copy it when a profile moves to a fresh care base.
- No screen, method, view base or test writes it.

## Proposal

1. `src/careWire.js` rejects `about`, like any unknown key. The comment at the
   top no longer lists it.
2. The move and own-device copies stop copying it (`moveWire.copies`,
   `careMove.js`, `ownDevices.js`).
3. The wire protocol gets a dated note in section 4: `about` removed
   2026-11-30, unused; a future protein goal adds its own row through a new
   proposal.
4. Tests: `about` is rejected for owner and helper; `copies('about')` is false.
   The test that lists rows a move copies drops it.

## Compat

Nothing is released and no build ever wrote the row, so no care base holds one.
If one did, the apply step would ignore it from this build on.

## Not chosen

Keeping the row and checking its fields (numbers in a sane range, nothing
else). That keeps health data the app does not use in the protocol, and the
row would still have no screen.

## Rollback

Revert. Nothing stored changes.
