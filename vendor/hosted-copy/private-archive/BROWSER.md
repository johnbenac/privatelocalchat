# The hosted copy in a browser (T3642)

`hosted-browser.mjs` keeps an app's own bytes in the `library/v1` service, sealed on the device. It speaks the same protocol as
`hosted-copy.mjs`; [README.md](README.md) explains it. The difference: here the content is a `Uint8Array` whose format only the app knows, and
the module does not store it on the device. Private keys, the library key and the content never leave the page unsealed.

```js
import {connect, createHosted, indexedDbStore, joinHosted, newDevice, openHosted, proposeDevice, recoverHosted} from '.../hosted-browser.mjs';

const service = connect({base, token});              // token: a string, or a function (may be async) that gives the present one
const store = indexedDbStore('name');               // one small record per device; or your own {read(), write(bytes), lock(fn)}
const device = newDevice(seeds);                    // {ed25519, mldsa65, xwing}, 32 random bytes each. The app keeps the seeds.
                                                    // The recovery key is made the same way; only its publicKeys are given here.
// Start
const hosted = await createHosted({service, store, device, recovery});     // recovery: public keys, or null said aloud
let {copy} = await hosted.publish(bytes);           // keep `copy` beside the bytes, in one transaction
save(await hosted.kit());                           // JSON, into the person's safe with the recovery key
({copy} = await hosted.publish(newBytes, {after: copy}));
// Later, in a new page
const hosted = openHosted({service, store, device});
const {bytes, copy, time, passed} = await hosted.restore(); // time: seconds, as the publishing device wrote it
// A second device
const request = await proposeDevice({service, library: kit.library, device});       // new device; the person carries request and kid
const kit = await hosted.accept(request, {kid});                                    // administrator device, kid compared by the person
const hosted = await joinHosted({service, store, device, kit});                     // new device, then restore()
// Every device is lost
const {hosted, bytes, copy, time, from, passed} = await recoverHosted({service, store, device, recoveryDevice, kit, approved, administrator});
```

| Call | Gives | |
| --- | --- | --- |
| `publish(bytes, {after})` | `{copy}` | `after`: the copy these bytes were made from. Leave it out only for the first publication. Refused with `copy_newer` if there is a newer copy. |
| `restore()` | `{bytes, copy, time, passed}` | The newest copy, opened and checked. Changes nothing in the service. `passed`: see "When the newest copy is of no use". |
| `accept(request, {kid})` | the new kit | Administrator device. Also publishes the newest content again, for the new device. |
| `revoke(kid)` | the new kit | Administrator device. New library key, newest content again. |
| `changeRecovery(publicKeys)` | the new kit | Administrator device. `null`: no recovery any more. Also for a library that began without one. New library key. |
| `status()` | `{library, admin, members, recovery, passed}` | From this device's own record, without a request: the library, the administrator's kid, all members' kids (the administrator too), the recovery key's kid or `null`. As of the newest copy it opened or made. `passed`: the copies this device ever passed over, the newest first, at most 100. Nothing secret. |
| `kit()` | the kit | Its fields are the module's own: use `status()` to show something. Renew it in the safe after `accept`, `revoke`, `changeRecovery` and `recoverHosted`. |
| `approve(kid, {administrator})` | | After `signer_unknown`, as in the README. |
| `deleteOlder()` | `{deleted, skipped}` | Every copy but the newest. |
| `sync()` | `{head, sequence, current, refused}` | Follow the history and finish an open step. |
| `deleteAll()` | | The library in the service and the record in `store`. |

## When the newest copy is of no use

A member can sign nonsense, and a service can lose a copy: `copy_missing`, `copy_altered`, `list_refused`, `key_refused`. An answer that may pass, such as
a rate limit or the page of a proxy or a network login, is never taken for that: it is `service_unavailable` or `answer_invalid`, and nothing happened.

- **The administrator device goes back to the newest copy that is of use.** `restore()` gives that one. `accept`, `revoke` and `changeRecovery` publish it
  again, on top of the useless ones: `revoke(kid)` removes the device that made them in one call. They never use the app's own bytes; those follow with
  the next `publish`, or after `copy_newer`.
- **`passed` lists the newer copies it could not use**: `{copy, time, kid, code}`, `kid` being the device that signed. After a step read it in `status()`.
  `recoverHosted` does the same and says in `from` which copy it took. **Show it if it is not empty:** newer content may be missing, and a false service can cause that too.
- `publish(bytes, {after: copy})` with the `copy` of that `restore()` goes on top as usual.
- If no copy at all is of use, these calls fail, and the error has the newest one as `copy` and its signer as `kid`. Only then does the administrator device put
  the app's bytes in its place: `publish(bytes, {after: error.copy})`. Then the step again. While any copy is of use that is refused with `copy_newer`.
- Any other device gets the error, keeps its bytes and waits for the administrator device.
- **At every `restore()` compare its bytes with those that the app holds, before replacing them**, also if nothing here is unpublished and `passed` is
  empty. What this device published may be among the passed or lost copies, and then only the devices that hold it can bring it back. Only the device that
  went back knows `passed`; the others see just a new copy.
- An administrator device that started again from an old kit may find that no copy with the present member list is left. `restore()` still gives the bytes, but
  `publish`, `accept`, `revoke` and `changeRecovery` say `list_refused`: a removed device could come back with the old list. `recoverHosted`, or
  `deleteAll` and a new library.

## Rules for the app

- **On `copy_newer`: `restore()`, bring the two together, `publish(merged, {after: copy})`** with the `copy` of that restore.
- **After an error, a lost answer or a closed page make the same call again.** A step is one signed commit: until it is there, the previous
  copy stays the newest and readable. After `createHosted` stopped, use `openHosted` and `sync` (`pin_missing`: nothing was made, create again).
- Make a device's seeds once, under a lock of your own, before `createHosted` or `proposeDevice`: two tabs that each make some are two devices
  (`pin_invalid`).
- `after` stays valid over `accept`, `revoke` and `changeRecovery` on this device when they found no newer copy: the content is the same.
- `accept`, `revoke` and `changeRecovery` need no bytes. `revoke` and `changeRecovery` need a first publication (`nothing_published`).
- `store`: `read()` gives the bytes last written, or `null`; `write(bytes)` is durable when it resolves, `write(null)` removes the record;
  `lock(fn)` runs `fn` alone among all tabs and gives its result. The record holds no private key in the clear, but keep it: without it use
  `joinHosted` with a kit.
- Every call above, `createHosted`, `joinHosted`, `recoverHosted` and `proposeDevice` fail only with a `.code` of this table (`CODES` in the module).

| Code | Meaning, and what to do |
| --- | --- |
| **Later or again** | |
| `service_unreachable`, `service_unavailable` | No answer, or the service has a fault or is busy. The same call later. Also when the page's origin is not listed. |
| `unauthorized` | The token was refused, with a token function twice. Get a new one, then the same call. |
| `head_changed`, `membership_changed`, `recovery_position_changed`, `not_sent`, `upload_refused` | The step did not happen. The same call again. |
| `time_window_invalid` | The step did not happen: this device's clock is wrong, more than a minute ahead or five behind. Correct it, then the same call. |
| `quota_exceeded` | The account's room is used up. `deleteOlder`, or more room. |
| **The app goes on** | |
| `copy_newer` | There is a copy these bytes do not contain. `restore()`, merge, `publish(merged, {after: copy})`. Also on a device that stays when another one was removed. |
| `nothing_published` | There is no copy yet. The administrator device publishes first. |
| `device_revoked` | The service says that this device was removed, by `revoke` or because a recovery replaced all devices. Keep the bytes here. To come back it needs new seeds, a new `store` and `accept`. |
| `key_refused` | No key for the newest copy, and this device is not listed as removed: it was not accepted yet. `accept` on the administrator device. |
| `signer_unknown` | A device signed that this one does not know, and no copy of the administrator that is still there names it: `error.kid`, `error.administrator`. The person compares, then `approve`, as in the README. |
| `not_administrator` | Only the administrator device (`status().admin`) can do this. |
| `device_unknown` | `revoke`: no member has this kid. Read `status().members` again. |
| `cannot_revoke_self` | `revoke`: this is the administrator device itself. A recovery replaces it. |
| `device_not_approved` | `accept`: the request is not from the device with this kid. Compare again; do not go on. |
| `request_unknown` | `accept`: the request is used up or expired, or this kid was removed before. The new device makes a new request; a removed one with new seeds. |
| `device_known` | `proposeDevice`, `recoverHosted`: this device is or was in the library. If it was let in: `joinHosted`. If it was removed: new seeds. |
| `recovery_mismatch` | This is not the present recovery key: it opens no copy, or the service has another one by now. |
| `feature_unavailable` | `changeRecovery`, and `revoke` of a device that never got in: the service is too old for it. |
| `object_too_large` | More than fits in one copy (about 512 MiB). Nothing was sent. |
| **The record in `store`** | |
| `pin_missing` | It is not there. If `createHosted` stopped: call it again. Otherwise `joinHosted` with a kit and the same seeds. |
| `pin_invalid` | It is not of this device, or damaged. Look for another set of seeds first; if there is none, use an empty `store` as for `pin_missing`. |
| `pin_exists` | It is there already, for this or another library. `openHosted`, or another `store`. |
| **A mistake in the call** | |
| `bytes_required` | `publish` takes a `Uint8Array`. |
| `recovery_choice_required` | `recovery` was left out. Ask the person, or say `null`. |
| `keys_invalid` | The recovery key's public keys are not the `publicKeys` of a `newDevice`, or they are this device's own. |
| `kit_invalid` | This is no kit of this module. |
| `service_not_private` | `connect`: `base` is neither HTTPS nor this machine. |
| **Something is wrong in the service** | |
| `copy_missing`, `copy_altered` | It lost or changed the newest copy, or a member signed one that is not there. See "When the newest copy is of no use". |
| `history_changed`, `answer_false` (also: it hid a device), `answer_invalid`, `keys_substituted`, `device_inserted` | It contradicts what was verified. Stop, keep the bytes, ask the operator. |
| `removal_unproven` | It lists the device as removed, but the signed history does not show it. Do not count it as removed; ask the operator. |
| `not_found` | The library was deleted, or the token is of another account. |
| `list_refused` | A member sealed a wrong or old device list in front of the content. See "When the newest copy is of no use". From `deleteOlder` on the administrator device, if `restore()` works: publish once, then again. Nothing was deleted. From a step or `publish` of an administrator device whose `restore()` works: its kit was too old, see there; `recoverHosted` or `deleteAll`. |
| `unexpected` | Nothing of the above: `error.cause` is the error itself, for example from `store`, from the token function, or a refusal such as `access_required`. Report it. |

## What to load

Serve `foundation/library/wire.mjs`, `device-recovery.mjs` and `profile/`, and here `hosted-browser.mjs`, `hosted-protocol.mjs`,
`object-web.mjs` and `object-format.mjs`, in the same folders to each other; or let a bundler collect them. Unbundled they need
`library/wire.importmap.json`, resolved to where `profile/` is. The page needs a secure context (HTTPS, or this machine).

A page on another origin than the service must be in the service's `browserOrigins` ([RUN.md](../library/RUN.md)). A listed page can
use the service with a token, no more. Cookies are neither sent nor accepted. Without that list the calls fail with `service_unreachable`.

## Who may read and sign

Each copy has a small list in front of the app's bytes, sealed with them: the members, and the present recovery key's designation. The administrator
device signs it, with a version that only goes up. A device takes a list only from the administrator it already knows and never an older one. So a
member cannot let anybody in, and the service cannot either. Only the administrator device compares the service's device list with it; for other
devices an inserted device shows when it signs something (`signer_unknown`).

## After `changeRecovery`

- The former recovery key opens nothing that is published from then on by a device that knows of the change, and the service refuses it for a recovery.
  A service that hides the change from a device can still make that device seal its next copy for the former key.
- With the same key as before it does nothing: it does not renew that designation's ten years. To renew them, name a new key.
- **It still opens the older copies, as long as the service has them.** Run `deleteOlder` when it was changed because it may be in other hands.
  Copies that somebody took from the service before stay readable to that key for ever.
- The same holds for a removed device. Renew the kit in the safe: it names the present recovery key's designation and the signers. An older kit still
  works with the present recovery key if every signer since is known (`approved`).
- An expired or forgotten recovery key is no reason to stop: any time the administrator device is there, it can name another.

## Limits

- What the README says a device cannot notice or prevent holds here too, also that only the administrator device lets in or removes.
- The whole content goes with every step, at most about 512 MiB; `accept`, `revoke` and `changeRecovery` fetch it and send it again.
- `deleteOlder` asks about every commit there ever was, a few requests each, also those it cleared before. Not after every `publish`.
- The device's seeds and keys, and the library key while it is used, are plain bytes in the page's memory, not keys that the browser locks away.
- Whoever can run code in the page has its keys. The module cannot protect them from the app's own scripts, extensions or a changed page.
- Browser storage can be cleared by the person or the browser: ask for persistent storage, and keep the kit and the recovery key elsewhere.
