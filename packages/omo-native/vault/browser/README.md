# Browser sign-in feasibility on macOS

**Decision for [Phase 6](https://github.com/jaehc90/oh-my-openagent/pull/2): keep sign-in manual.**
A user must handle sign-in outside agent control. Do not give an agent the signed-in
profile afterward. Even an existing session may authorize sensitive actions.

This standalone experiment has no link to a routine, grant ledger, system credential
store, browser extension or live profile. It makes no sign-in attempt. The only outcomes
are a local rehearsal or a stopped attempt. Nothing can upgrade either into an approval.

## Reproduce the offline checks

From the repository root on a Mac with Swift 6 and WebKit, run

```sh
make -C packages/omo-native/vault/browser test fixture-test
make -C packages/omo-native/vault/browser trial
```

The second command needs a graphical login session. It creates no visible login window.
Each case uses a new [in-memory WebKit store](https://developer.apple.com/documentation/webkit/wkwebsitedatastore/nonpersistent%28%29)
with page scripts and [Web Inspector](https://developer.apple.com/documentation/webkit/wkwebview/isinspectable)
disabled. The trial loads fixed HTML bytes locally. Its synthetic base URL
`https://signin.invalid/login` does not establish DNS, TLS or server identity.

- [Handoff.swift](Handoff.swift) allows one top-level GET at the exact address. The
  address must match again at commit and finish. A missing target, subframe, repeated
  request, changed URL, clock rollback, stop or 60-second expiry closes the attempt.
  Byte comparison covers the URL WebKit presents. WebKit can normalize earlier input.
- [Trial.swift](Trial.swift) checks the browser's navigation callbacks and observes
  URL changes. It cancels authentication challenges and stops on redirects, load
  failures or process termination. Each case times out after roughly ten seconds.
  The executable accepts no site, profile, account, debugging endpoint or grant.
- [Tests.swift](Tests.swift) exercises the policy including rejection of 17 URL variants.
  In the macOS trial the expected initial result is `entry -> manual`. The child frame
  is refused. Repeated load, fragment navigation, lookalike host, HTTP, alternate port
  and query changes are stopped. A different outcome fails the trial.
- [FixtureTests.py](FixtureTests.py) checks the generated form and argument handling.
  The fields start empty, carry no submission names and live in a local dialog. The
  page forbids scripts, remote resources and form submission. There is no website
  message handler, remote debugging channel, cookie return or credential input API.

## Password manager feasibility

These are candidates for an isolated human trial. None was connected during the offline checks.

| Candidate | Owner-side check | Remaining limitation |
| --- | --- | --- |
| [Apple Passwords in Safari](https://support.apple.com/guide/safari/ibrwf71ba236/mac) | Evaluate Safari AutoFill with an isolated test account and a disposable login. | The standalone WebKit experiment does not exercise Safari or prove isolation from desktop automation. |
| [Bitwarden](https://bitwarden.com/help/uri-match-detection/) | Select Exact URI matching for one disposable item at the approved HTTPS login URL. | A matching suggestion cannot prove a trusted top-level frame or protect the resulting session. |
| [1Password](https://support.1password.com/autofill-behavior/) | Evaluate the exact-host option, which includes the port. | Host matching alone leaves the path, redirects and agent access unchecked. |

## Human-only follow-up

1. Use a separately provisioned test machine or isolated OS account with a fresh browser
   profile and a disposable password manager vault. Keep the agent disconnected throughout.
   Never copy a personal profile or enable remote debugging. Use a test HTTPS site controlled
   by the owner. Do not weaken certificate checks or change OS security permissions.
2. To rehearse suggestion behavior, generate the inert page after building the trial.

   ```sh
   .omo/plans/phase6-build/browser-trial --fixture > .omo/plans/phase6-build/login.html
   ```

   The owner can place that static page on the isolated test site. It contains no server
   login logic. Completing the dialog is **not** evidence of authentication.
3. With an approved test service and only fictional data, separately test a real manual
   login. Verify the origin, top-level frame and account before any interaction. Stop
   on navigation, popup, identity change, lock or an unexpected prompt. End the test
   session and discard the profile. Record only pass, fail or unverified for each control.
4. Before considering an agent handoff, independently demonstrate enforced exclusion
   from page fields, DOM, accessibility input, clipboard, screenshots, session cookies,
   network inspection and debugging traffic for the entire handoff. Test cancellation,
   lock, sleep and navigation on a provisioned host. A trusted broker would also need
   authenticated identity and an operation-specific authorization for any later use.

The offline trial cannot prove those exclusions. No password-manager sign-in, privileged
browser handoff, reusable session, screenshot or live authentication result is part of it.
