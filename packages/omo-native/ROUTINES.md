# Personal writing routines

This fork adds `omo routine` to the Native launcher. It takes a reading list and writing
guide and produces a local inbox of draft LinkedIn posts. The author decides what to export.
There is no social network login, background installation or publish command.

## Try the offline example

From the repository root with Node 24+ or Bun 1.4.4, use a fresh OmO home. The demo uses a
fictional source and a deterministic template. It needs no dependencies or model key.
The short shell function below runs this checkout even if another version is installed globally.

```sh
export OMO_HOME="$(mktemp -d)"
writing_inbox() { node packages/omo-native/bin/omo.js routine "$@"; }
writing_inbox example > "$OMO_HOME/reading.json"
writing_inbox propose "$OMO_HOME/reading.json"
writing_inbox approve 1
writing_inbox prepare morning
writing_inbox run morning
writing_inbox review 1
```

Press Enter to leave the draft open. Type `verified` only after checking the claims.
To edit an open draft, save its JSON, edit the fields and submit it against its current revision.

```sh
writing_inbox packet 1 > "$OMO_HOME/edit.json"
# Edit the JSON file before continuing.
writing_inbox edit 1 1 "$OMO_HOME/edit.json"
writing_inbox show 1
writing_inbox accept 1 2 --verified
writing_inbox export 1 > "$OMO_HOME/accepted.json"
```

The two numbers after `edit`, `accept`, `reject` and `record` are run ID and revision.
An old revision cannot approve a newer edit. Export means an accepted local snapshot. The
`export` command prints it for copying. A stale claim ID fails validation. Flags for numbers,
links, first-person statements and evidence overlap are heuristic. Check every assertion yourself.

## Try a manual vault request

This preview uses fictional data and opaque item, account, profile and routine IDs.
Never put a key in these fields. The signed broker connection is still disabled. The example
stops at `waiting`, even if `OMO_ROUTINE_API_KEY` exists. Existing routines keep their current
credential settings. Leave those settings in place until you have verified a live replacement.

Run this in a fresh shell from the repository root. The temporary directory keeps the trial
separate from your existing routine history.

```sh
export OMO_HOME="$(mktemp -d)"
export OMO_CODING_AGENT_DIR="$OMO_HOME/agent"
writing_inbox() { node packages/omo-native/bin/omo.js routine "$@"; }
writing_inbox example --vault > "$OMO_HOME/manual.json"
writing_inbox propose "$OMO_HOME/manual.json"
writing_inbox approve 1
writing_inbox prepare morning
writing_inbox run morning
writing_inbox vault-status
writing_inbox resume morning
writing_inbox vault-activity
writing_inbox pause
```

- `approve` selects the local configuration. Only the trusted owner interface can authorize
  a credential. A draft still needs a separate human review before local export.
- `prepare` freezes the sources. With empty feeds this uses the fictional example.
  `run` with the same name returns an existing waiting run. Only `resume` rechecks it.
  A missing connection leaves it waiting. A denied request ends that run.
- `vault-status` lists up to 100 recent waiting, dispatching or uncertain runs.
  `connected` reports whether the launcher has a transport. It says nothing about unlock or
  authorization. `vault-activity` shows up to 100 local events. The owner audit stays in the broker.
- `unknown` means a request may have incurred a charge. Check with the owner before creating
  another run. Neither `run` nor `resume` resends an uncertain request.
- `pause` cancels local waiting work. It cannot recall a dispatched request. Scheduling,
  instruction-based planning, teaching and learning are disabled for vault versions.

For recovery, `inbox --vault` lists recent pending, uncertain, denied, failed and review
runs without source text. Use `show RUN` privately to inspect a particular run.

Pausing or replacing an active vault version queues cancellation for that binding.
`purge --delete-local-data` deletes routine drafts and history and queues detachment of
all vault bindings. Neither action deletes the vault credential. If the broker is offline,
`pendingCancellations` reports the outstanding count. Only digests, cancellation kinds
and request IDs remain in the queue after purge. Use `vault-sync` to retry. The preview has
no live connection, so those requests stay queued. Treat remote cancellation as unconfirmed
until acknowledged and revoke in the owner app when needed.

See [the vault test guide](VAULT.md) for the separate-process approval and export exercise.
The [restricted scheduling pilot](VAULT.md#phase-5-restricted-schedule-pilot) runs only with
a synthetic host and a virtual clock. Routine timers cannot authorize a vault operation.

## Configure a real routine

Use a persistent private profile for ongoing work. An existing `OMO_CODING_AGENT_DIR` or its legacy
equivalents takes precedence over `OMO_HOME`. Use different OS accounts for different people.
The SQLite database under the agent directory at `routines/personal.sqlite` contains private text
in plaintext. Use a protected device and keep the files outside source control and cloud sync.

1. Edit the example JSON. Set `feeds` to up to 32 public HTTPS feed URLs. Start with
   `["https://nodejs.org/en/feed/blog.xml"]` to test ingestion. Leave `model` as `demo` to run
   locally without AI. Use a fresh run name for each new read.
2. For AI writing, install the pinned dependencies from this fork with
   `bun install --frozen-lockfile --ignore-scripts`. Set `model` to `gpt-4.1-mini` and supply a
   dedicated `OMO_ROUTINE_API_KEY` to the process through your secret manager. The editor uses
   OmO's pinned Senpi AI provider directly, without tools, agent sessions, profile credentials,
   browser access or shell execution. Each call can incur API charges. The caller is responsible
   for authorizing the selected data for OpenAI.
3. Choose a daily time in 24-hour format, an IANA zone, a boolean `weekdays`, an audience and a
   guide. Optionally add an `instruction` such as “Weekdays at 8 AM Seoul time for product managers.”
   In AI mode, proposing this sends the instruction and current timing and audience to the model.
   The model can propose changes only to those fields. Feed URLs, guide and model stay under
   manual control. Omit the instruction to avoid calling a model during configuration.
4. Use `propose FILE`, then `preview VERSION` to check the settings and next three UTC instants.
   Use `approve VERSION` to select it for manual work. Use `prepare NAME` to fetch and inspect the
   inputs without a model request. `run NAME` reuses them. It sends the audience, guide, story
   IDs, dates, titles and excerpts to the configured model. Source URL fields are omitted. Excerpts
   may themselves contain identifying text. The model receives at most 64,000 prompt bytes and
   can produce at most 2,048 tokens within a 45-second request timeout.
5. Check `inbox`, `review RUN` and `history`. Review includes source links, missing feeds and
   warnings. The terminal renders text without executing markup. Treat links as untrusted.
   `show RUN` includes saved revisions, usage estimates and decisions. If every feed fails the run
   fails. If no new stories qualify the run is skipped. Reusing a request name returns the same
   run, even after a configuration change. Previously selected URLs stay excluded after rejection.

Feed support covers JSON Feed and a limited RSS 2.0 / Atom subset. The reader allows public IPv4
on HTTPS port 443, pins the resolved address, refuses redirects and limits each response to 1 MiB.
Use the final feed URL without credentials. Four readers collect up to 40 items in round-robin
order. The app never opens article pages or automatically follows links from stories.

## Teach once and review changes

- `teach VERSION POSTS.json` takes a local JSON array of 2–100 authorized writing examples.
  Reserve the final 10% (rounded up) for evaluation. Only the remaining excerpts inform the guide.
  The result is a proposed version. Use `preview VERSION` to review it before changing the active one.
- After manual publication, `record RUN REVISION FILE` saves a JSON object with `url`, `final` and
  optional `metrics` containing nonnegative integer impressions, comments, reactions or shares.
  This is an author report. No API verifies the post or fetches metrics.
- `learn RUN` compares the original draft with the recorded final text or accepted edit.
  Engagement metrics stay out of the writing prompt. For AI mode, append `--send-examples` to
  `teach` or `learn` to explicitly allow the examples or edits to go to the provider.
- Re-select any earlier guide via `approve VERSION`. `template VERSION` shares timing only, resetting
  examples, guide, audience, model and sources to demo defaults. A recipient sets up their own profile.

## Run and stop the timer

`enable VERSION` permits scheduling. `watch` runs a foreground poller on this computer until
paused or interrupted. Alternatively, invoke `tick` every minute from your own scheduler.
Scheduled runs read the approved feeds and go directly to drafting. Use manual mode if you
want to inspect each set of excerpts first. A sleeping Mac cannot execute a run. On wake the
latest missed occurrence runs and earlier ones are marked skipped. A repeated clock minute runs
once. A nonexistent minute is skipped. An abandoned lease can be recovered after three minutes,
up to three attempts. Duplicate triggers share a request key.

`pause` disables the timer and cancels outstanding work. It cannot retract already sent requests.
Manual runs remain available. Stop any external scheduler separately. `purge --delete-local-data`
clears routine records in this profile, including proposals and revisions. Remove any exported
files separately. No external action is possible from the CLI. The experimental action ledger is
only exercised with test connectors. It requires separate approval and treats a lost receipt as
unknown until reconciled.

## Verify

```sh
node --test packages/omo-native/test/routine*.test.js
bun check --no-script --all -p packages/omo-native/tsconfig.json
```

Use synthetic samples for the first trial. Before enabling any production connector, measure editing
time, check every citation, review ten drafts and run a week of scheduled trials. The automated
tests use simulated model responses and receipts. They do not establish writing quality, provider
availability, account isolation on a shared login or permission to automate a third-party service.
