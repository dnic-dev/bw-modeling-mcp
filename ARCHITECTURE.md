# Architecture — bw-modeling-mcp

Technical reference for the bw-modeling-mcp server: internal architecture, API discovery, and complete BW/4HANA Modeling REST API endpoint reference.

---

## Stack

| Component | Technology |
|---|---|
| Language | TypeScript |
| MCP SDK | `@modelcontextprotocol/sdk` |
| HTTP client | `axios` |
| XML parsing | `fast-xml-parser` |
| Runtime | Node.js 22+ |

---

## Authentication & Session Management

The BW Modeling REST API uses cookie-based sessions with CSRF token protection.

**CSRF Token Fetch:**
```
GET /sap/bw/modeling/discovery
Headers: X-CSRF-Token: Fetch
→ Response header: X-CSRF-Token: <token>
```

The token is fetched once at startup and reused for all subsequent write operations (PUT, POST). Session cookies are maintained across requests via `axios` cookie jar.

**Cookie mode (BW Bridge / SAML- or OAuth-fronted systems):** When `BW_COOKIE_FILE` is set, the client authenticates with cookies exported from an authenticated browser session instead of Basic Auth (`BW_USER` / `BW_PASSWORD` become optional). The cookie file is read in Netscape format (7 tab-separated fields) or as simple `name=value` lines. In this mode the stateful headers (`sap-client`, `X-sap-adt-sessiontype: stateful`) are not sent as defaults — BW Bridge rejects stateful requests with HTTP 401 when no backend session exists on the targeted app instance. Cookies loaded from the file are "frozen" and never overwritten by `Set-Cookie` responses. When the session expires, refresh the cookies in `BW_COOKIE_FILE` and restart the server.

**A short dump ends the session context.** A request answered with HTTP 500 has usually dumped, and the dump ends the stateful context on the server without saying so: the next request carrying the same `sap-contextid` hangs and fails as well on a classic release, or is answered "400 Session Timed Out" on BW/4HANA. `BwClient.get` and `BwClient.rawPost` therefore drop `sap-contextid` after an HTTP 500 (`rawPost` also after "Session timed out"), and the next request opens a fresh context under the same logon. Nothing held in the old context survives the dump, a lock included, so nothing is lost. The search service is where this shows: it answers a type filter it does not support with a dump, and `bw_search` falls back to an unfiltered search in the fresh context. A context the server ended without a dump shows the same way on the token fetch: BW/4HANA answers it with HTTP 400 instead of a token (seen right after activating a CompositeProvider), so a token fetch answered 400 drops `sap-contextid` and is repeated once.

**Every session ends with the tool call that opened it.** Each `BwClient` logs on with its own token fetch and runs stateful, and a tool call builds several of them (the call's client, fresh sessions against the model buffer, a session of its own for a classic InfoObject write). Each one left an ICF session with its user context in SM04 until the plug-in timeout, tens of MB each. `withSessionScope` (`src/bw-client.ts`) wraps every tool call, `tools/list` and the platform detection: every client that receives a response during it is collected through an `AsyncLocalStorage`, and when the call is over each one is ended in the background, so the answer does not wait for it. Ending takes two requests, sent with the client's cookies and without a new token fetch: a stateless `GET /sap/bw/modeling/repo/is/systeminfo` ends the stateful context (`sap-sessioncmd=close` does not on `/sap/bw/modeling`), and `GET /sap/public/bc/icf/logoff` ends the logon. The logoff goes out without `sap-contextid`: that cookie names the context the first request has just ended, and the ICM answers a request for an ended context with 400 before the logoff handler runs. Neither request carries the SSO ticket (`MYSAPSSO2`), since on a session that has already timed out the server would log on afresh with it and leave a new session behind. The jar is emptied before they go out, so a client used again afterwards logs on afresh. A client that holds a lock is skipped, because the lock registry routes the unlock through its session; `unlock()` ends that session once its last lock is released, when it belongs to an earlier call. On shutdown (stdin closed, or SIGINT/SIGTERM/SIGHUP/SIGBREAK) `closeAllSessions` ends every remaining session, lock holders included, which releases their enqueues; it is given 5 seconds. Cookie mode ends nothing, because the logon belongs to the browser. `BW_SESSION_CLOSE=off` switches it off for a proxy that injects a session of its own, which a stateless request would end.

**Connections are shared, sessions are not.** The SAP session travels in the cookies, not in the TCP connection, so every `BwClient` draws on one keep-alive HTTPS agent (`src/bw-client.ts`); idle sockets are closed after 30 seconds, well below the ICM's own idle limit, so no request goes out on a socket the server is closing. Without it every request opened a TCP and TLS connection of its own, and on some hosts a share of new connections stalled for about 20 seconds. Behind the Cloud Connector proxy no connection is reused: the connectivity proxy ties a connection to the authentication of its first request and refuses a later request on it that carries `SAP-Connectivity-Authentication` when the first did not, and several principals would otherwise share a socket.

**The first DataPreview statement on a client runs alone.** Several metadata readers send their table reads at once. On a classic release, reads that arrive together before a session exists each open their own, and all but one fail with HTTP 500 — and on the hosted transport every tool call starts on a fresh client, so this hit every such read there. `queryTable` (`src/tools/metadata_sql.ts`) therefore holds every statement on a client until the first one has returned, after which they run in parallel; if the first fails, the next caller opens the session in its place. A retry after HTTP 500 or "Session timed out" stays as the fallback.

**Important:** Lock and write operations on the same object must use separate `BwClient` instances (separate `sap-contextid` session cookies). SAP's internal buffer caches object state per session — reusing the same session for both Lock and PUT causes null pointer crashes in the ABAP backend (`CL_RSTRAN_TRFN=>GET_PROGID`). This is not documented in the API — discovered via ABAP debugging.

**Central hosting (SAP BTP Cloud Foundry):** The HTTP transport (`src/http.ts`) puts XSUAA OAuth in front and a BTP destination behind. XSUAA authenticates each caller and carries the `read` / `analyst` / `write` scopes (`src/scopes.ts`, which also filters `tools/list` per role). `analyst` is a strict subset of `read`: it exists to hand a business user a fourteen-tool client rather than a hundred-tool one, not to narrow anyone's permissions, so adding it took nothing away from a reader. A tool therefore carries the *set* of scopes that admit it rather than one required scope, and `write` admits everything. The bearer middleware is given no `requiredScopes`: it would name them in the `scope` of its 401 challenge, and an MCP client requests the challenge's scope in preference to `scopes_supported`, so naming `read` there produced tokens with `read` alone. The client requests all three and XSUAA grants those the caller's role collections hold; `/mcp` refuses a token holding none. Every new authorization shows an approval page naming the requesting client and its return address before the XSUAA login, even when an SSO session already exists; the callback is bound to the browser that approved, and the local authorization code to the client and its return address, so a registered client cannot complete a sign-in the user did not approve. Token refresh does not repeat the approval. XSUAA redirects only to this server's own `/oauth/callback`, so its `redirect-uris` list holds that one exact URL and no client addresses. A client that registers itself dynamically gets a signed, stateless `client_id`, which survives restarts and redeployments and does not expire by age (`dcrTtlSeconds: 0`): Copilot Studio caches its `client_id` and does not register again when it is refused, so a finite lifetime meant a periodic outage until the connection was recreated by hand. All registrations are revoked together by rotating the signing secret, which a new XSUAA binding also does. A second, independent filter decides what the *system* can answer rather than what the caller may invoke (`src/platform.ts`): the platform is detected once per process from `bw.b4hanamode` and the discovery document, and a tool is offered only where the resource behind it exists. `BW_PLATFORM` overrides the verdict; see [Platform Detection & Tool Surface](#platform-detection--tool-surface). The destination (`src/destination.ts`) decides the BW identity: with `BasicAuthentication` all callers share one technical user; with `PrincipalPropagation` each caller reaches BW as themselves via a short-lived X.509 certificate issued by the Cloud Connector and mapped to an ABAP user by CERTRULE. The server is stateless — a fresh `BwClient` per request, held in an `AsyncLocalStorage` (`src/request-context.ts`) so concurrent users never share a session. stdio (`src/stdio.ts`) is unaffected: one process, one user, no auth. Setup: `docs/CENTRAL-HOSTING-SETUP.md` and `docs/CLOUD-FOUNDRY.md`.

Everything that talks to BW goes through `BwClient`, including the `raw*` helpers and the Push API. The proxy transport and the `Proxy-Authorization` header (plus an optional `SAP-Connectivity-SCC-Location_ID`) are attached by the client's interceptor, so any call path that builds its own `axios` instance silently loses them and tries to resolve the virtual destination host itself.

---

## Lock → Read → Modify → PUT → Activate Pattern

All write operations on BW objects follow this protocol:

```
1. POST /sap/bw/modeling/{type}/{name}?action=lock
   → Response body: lockHandle (long hex string)

2. GET  /sap/bw/modeling/{type}/{name}/m
   → Full XML of the object (inactive version)

3. Modify XML in memory

4. PUT  /sap/bw/modeling/{type}/{name}/m?lockHandle={handle}
   → Send full modified XML (never partial updates)

5. POST /sap/bw/modeling/activation
   → Promotes inactive version (m) to active (a)

6. POST /sap/bw/modeling/{type}/{name}?action=unlock  (if not activating)
```

**Object versions:**
- `m` = inactive/modified version (what you edit)
- `a` = active version (what is in production)

Always read `m`, write to `m`. Activation promotes `m` → `a`.

**What a GET returns is not always what a PUT accepts.** Two cases are stripped or rewritten
before sending the document back:

- A query (and a CKF, RKF or structure) saved with errors comes back with `<Qry:messages>`
  check markers inside the document. They are output only; a classic release rejects a PUT that
  carries them (`PARSE_MODEL` cannot process element `messages`), so the query engine removes
  them before the mutation.
- A CompositeProvider element copies the `<inlineType>` of its source field, which a classic
  release serves with a child element and BW/4HANA serves self-closing. The element takes the
  self-closing form only. `globalElementName` on that tag is the "direct usage by name" switch a
  query depends on (`compositeInlineType` and `withGlobalElementName` in
  `src/tools/composite_provider.ts`). Field groups are `<dimension>` declarations at the end of
  the model, referenced from each element's `dimension` attribute; a referenced group is always
  declared.

A delete that BW refuses releases its lock before the error is returned; a lock left behind
would block every later change of the object until the session times out.

- **Transformation aggregation.** The aggregation type of a rule (`RSTRANRULE-AGGR`) is not
  an attribute of the `<rule>`: it is `aggregationType` on the target field in the
  transformation's target segment, next to `defaultAggregationType` and
  `aggregationCanBeOverwritten`. The rule steps repeat the field name without it, so the write
  touches only the target segment. Every PUT of `bw_update_transformation` passes the document
  through one hook (`adjustXml`) that sets it, so a rule change and an aggregation change are
  saved together; an aggregation alone is saved without rewriting the rule.

Arguments a writing tool does not declare are refused before any request goes to BW
(`src/arguments.ts`). Handlers read the parameters they know, so anything else used to vanish
while the save still reported success. Only top-level names are checked. Read tools are not
checked: an ignored argument there changes no data.

Every call is then validated against the schema the tool publishes (`src/validate-arguments.ts`):
the handlers read their arguments with type assertions, which check nothing at run time, so the
schema is enforced before a handler runs. Nothing is converted; a value of the wrong type is
refused with the parameter named. In the focused mode the call is resolved to its full tool
first, so the schema that applies is the one of the operation, not of the tool that stands
for it.

`tools/list` adds a title and the MCP behaviour hints to every tool
(`src/tool-presentation.ts`). The hints come from the scope classification, so what a tool is
said to do and who may call it cannot drift apart.

---

## Transport Request Handling

Transport request numbers (`corrNr`) are passed as URL query parameters on PUT operations — not as HTTP headers:

```
PUT /sap/bw/modeling/{type}/{name}/m?lockHandle={handle}&corrNr={transport}
```

---

## Media Type Discovery

Media types for each BW object type are loaded dynamically at server startup from the Discovery endpoint:

```
GET /sap/bw/modeling/discovery
```

This returns a self-describing service document with all available workspaces, object types, and their required media types. The server filters out `+json` variants where XML is required (e.g. for Lock endpoints).

The discovered versions override the hardcoded media type defaults in both directions: a backend that serves an older resource version than the default rejects the higher one with HTTP 415, so downgrades are applied as well. The reconciliation keys on the collection name in the discovery document, and that name is not stable across releases — a classic system publishes InfoObjects as `infoobject` where BW/4HANA publishes them as `iobj`. The client maps the two spellings onto each other; without the mapping the discovered version would be filed under a key nothing looks up, and every InfoObject write would fail at the lock with HTTP 415 while the reads went through, because the read path sends a list of versions rather than one.

---

## Platform Detection & Tool Surface

Two independent filters decide what `tools/list` offers: the scope filter (what the caller may invoke, `src/scopes.ts`) and the platform filter (what the system can answer, `src/platform.ts`). This section is the second one. What it means for a user of a classic release is in `bw75/BW75-SUPPORT.md`; this is how it works.

**Detection.** `bw.b4hanamode` from `repo/is/systeminfo` states the platform (`STRICT` is BW/4HANA, `STANDARD` a classic release), and the discovery document lists the collections the system publishes. Both are read once per process, before the first tool call, and cached at module level because the HTTP transport builds a fresh `Server` per request. Detection never fails closed: a system that cannot be identified gets the full tool surface and a logged warning, because an empty server would be the worse failure.

**Filter.** A tool that addresses a `/sap/bw/modeling` collection is offered exactly where that collection is published, so the system itself decides rather than a hardcoded release list. The `/sap/bw4/…` APIs and the monitoring OData services are not in the discovery document; those follow the platform verdict. A hidden tool that is called anyway — a client with a cached tool list, or one connected to several instances — is answered with the reason instead of a request to BW.

**Substitute routes.** Hiding a tool leaves the model with the question but without the route: `bw_get_transformation` is gone, and nothing says the same content is in the metadata tables. `CLASSIC_SUBSTITUTE` in `platform.ts` maps every hidden read to the call that answers the same question (`bw_read_metadata_tables` with an object type, or `bw_xref`). The route is named in the message a stale client gets and in the server instructions at handshake time, narrowed to the tools this particular system hides. Extending it is one line per tool: teach `bw_read_metadata_tables` the object type, add the substitute entry, remove the tool from the catalog if it should become visible again.

**One route per backend.** Hidden tools are not rerouted behind their own description. The REST API and the metadata tables are different backends — the second is direct table access through ADT DataPreview — and keeping them in separate tools keeps that boundary where it can be governed: an installation that does not grant ADT simply does not offer `bw_read_metadata_tables`.

One exception, an addition rather than a switch: on a classic release `bw_xref` on a provider adds the analysis processes that write to or read from it, from `RSANT_PROCESSI` (`ASC_TYPE` 004 "sends data to", 005 "receives data from"). The backend's where-used index leaves them out, and no release has a REST route to them, so without the addition a DSO filled by an analysis process has no visible origin. The REST answer stays complete on its own, both tools sit under the same `read` scope, BW/4HANA (which has no analysis processes) is never queried, and a failed table read — no ADT authorization, service inactive — is reported as one line instead of failing the call. Direction for transformations and DTPs comes from their titles in the same where-used feed, which have the same format on both platforms.

A second addition follows the same rules on both platforms: aggregation levels. `RSPLS_ALVL` (`AGGRLEVEL` → `INFOPROV`) is read for the levels on a provider and for the provider under a level, `RSPLF_SRV` (`INFOPROV` = the level) for the planning functions on a level. The where-used index omits the level under its provider on a classic release, lists it without direction on BW/4HANA, and never lists the provider under a level. A level is upstream of its provider, a planning function upstream of its level. Hits the index already has keep their place and take over direction, status and description from the table; the provider type comes from the same lookup the MultiProvider parts use. An InfoObject that merely appears as a characteristic in a level is not marked — only the one the level is built on.

**Write status.** `src/classic-writes.ts` records the verdict of every write tool on a classic release (verified, blocked, untested) and `bw_system_profile` prints it, so the tool surface and the statement about it cannot drift apart.

**ICF error page.** A 404 whose body is the HTML "Logon Error Message" page is replaced by the sentence it means, naming the path and the route that works instead. ADT exception documents pass through unchanged, because callers parse them.

**`BW_PLATFORM`** overrides the verdict (`auto` by default):

| Value | Effect |
|---|---|
| `auto` | detect; if detection fails, offer the full surface and log a warning |
| `classic` | force the classic verdict, even when detection failed — for a 7.5 system the server cannot reach for detection |
| `bw4` | switch the platform filter off entirely — the escape hatch if a tool is hidden that does work on your system |

---

## Focused Tool Surface

The focused surface (`src/surface/focused.ts`), the default since the tool-selection benchmark showed it
holds up, puts a reduced surface in front of the full one without touching a handler; `BW_TOOL_MODE=full`
offers the full one instead. The operation table maps every full tool to one focused tool and one discriminator
value (`type` for reads, `operation` for everything else; no full tool has a parameter of either name).
Everything else is derived from that table and the full tool definitions at `tools/list` time: the
discriminator enum with a one-line summary and the required parameters per value, the union of the
members' parameter schemas (reads share one `name`, translated back to the member's own parameter on
the call), and the folding of nested item schemas above a size limit to type plus first sentence with a
pointer to `bw_describe`, which answers with the member's full schema. Because the focused tools are built
from the *offered* full tools, the scope and platform filters need no second table: what they remove is
gone from the discriminators too. A call is resolved to the full tool and handed to the same dispatcher,
so the full tool's scope check, platform check and argument validation apply. Full tool names stay
callable in focused mode, and the full tool names in the platform instructions are rewritten to the
focused calls. The test suite asserts that every full tool is covered exactly once, that the full
mode is unchanged, and that the payload stays about a third of the full one; a tool-selection
benchmark sends the same prompts against both surfaces and compares the first call's tool and parameters.

## Push API

Write-interface aDSOs support direct data push via a separate API:

```
Base URL: /sap/bw4/v1/push/
CSRF:     GET /sap/bw4/v1/push/requests → X-CSRF-Token header
Body:     JSON array of records
Success:  HTTP 204 No Content
```

The Push API is a different base URL, not a different client: `bw_push_data` and `bw_get_push_schema` issue their calls through the same `BwClient` (`rawGet` / `rawPost`) as every other tool. That is what makes them honour the BTP destination, principal propagation and the Cloud Connector proxy — a private `axios` instance here saw none of those and failed with `ENOTFOUND` behind a connectivity proxy.

---

## Source Structure

```
src/
├── index.ts              # createServer() — tool definitions and dispatch; a run-as-main guard also makes it a valid stdio entry
├── stdio.ts              # stdio transport entry point (default bin) — one process, one user, no auth
├── http.ts               # HTTP transport entry point (SAP BTP Cloud Foundry) — Express + XSUAA OAuth, a fresh per-request BW client
├── auth.ts               # OAuth endpoints in front of /mcp: redirect allowlist, client credentials in the header,
│                         # refresh tokens bound to their client, rate limits that fit shared addresses
├── refresh-binding.ts    # sealing a refresh token to the client it was issued to
├── redirect-allowlist.ts # the known redirect URIs and the strict mode that limits registration to them
├── transport-guard.ts    # Host and Origin check and the per-user rate limit of /mcp
├── redact.ts             # errors sent to a remote caller: backend address taken out, response documents reduced to their message
├── request-path.ts       # every request to BW checked for relative segments and foreign addresses before it is sent
├── destination.ts        # builds a BwClient from a BTP destination (PrincipalPropagation or BasicAuthentication)
├── request-context.ts    # AsyncLocalStorage holding the per-request BW client under principal propagation
├── scopes.ts             # read/write scope classification and tools/list filtering for XSUAA role-based access
├── surface/
│   └── focused.ts        # the focused tool surface: operation table, schema derivation, call resolution, bw_describe
├── soap-rfc.ts           # calling an RFC-enabled function module over /sap/bc/soap/rfc, with a clear
│                         # message when the ICF service is inactive
├── arguments.ts          # refusal of undeclared arguments to writing tools
├── validate-arguments.ts # every call checked against the schema its tool publishes
├── tool-presentation.ts  # title and MCP behaviour hints of the listed tools
├── platform.ts           # BW/4HANA vs classic BW detection and the platform half of the tools/list filter
├── classic-writes.ts     # per-write-tool status on a classic release, printed by bw_system_profile
├── bw-client.ts          # HTTP client (CSRF, session, lock/unlock, GET/PUT/POST/rawGet/rawPost/rawPut)
└── tools/
    ├── activation.ts     # bw_activate, bw_check, bw_unlock
    ├── adso.ts           # bw_get_adso, bw_create_adso, bw_update_adso
    ├── adso_data.ts      # bw_set_adso_planning_mode, bw_delete_adso_data_all, bw_delete_adso_data_selective — BW/4HANA
    │                     # manage API for the runtime state and the data of an aDSO
    ├── adso_structure.ts # update_structure of bw_update_adso — indexes, hash key, field groups,
    │                     # plain-field changes and the rules that carry existing data; no I/O
    ├── afo_workbook_save.ts # bw_save_afo_workbook — RSAO_BICS_SAVE with the where-used list read from
    │                        # the AfO definition in the file, RSOBJS_ALTER_NODE_REFS for the role menu,
    │                        # RSAO_BICS_CLOSE to release the edit lock; all over SOAP RFC
    ├── afo_workbooks.ts  # bw_list_afo_workbooks, bw_get_afo_workbook (the file through RSAO_BICS_OPEN
    │                     # over SOAP RFC, no lock) — RSAOOBJ / RSAOOBJXREF through ADT DataPreview,
    │                     # query element UIDs resolved via RSZELTDIR, role menus from the
    │                     # RAAOE nodes in AGR_HIER (workbook name in SAP_GUID)
    ├── bpf.ts            # BPC Business Process Flows: the InA repository protocol (sorted keys, answers
    │                     # judged by their body), the reduced write form of a template, the nested
    │                     # workspace and its actions, variable and web application properties; the reads
    │                     # bw_list_bpf_templates, bw_list_bpf_template_versions, bw_get_bpf_template,
    │                     # bw_get_bpf_report_variables, bw_list_bpf_web_applications
    ├── bpf_instance.ts   # process instances and activity instances: monitor, to-dos, create, state
    │                     # changes, owner, complete / reopen / approve / reject
    ├── bpf_write.ts      # changes to a template draft: header, versions, activation, activities with
    │                     # their workspace, actions, R3TR BBPF onto a transport request
    ├── composite_provider.ts # bw_get_composite_provider, bw_create_composite_provider,
    │                     # bw_update_composite_provider — inputs, mappings, joins, field
    │                     # groups, name usage, settings
    ├── composite_provider_nodes.ts # view nodes of a CompositeProvider — insert_node, remove_node and
    │                     # the node every other action works on
    ├── composite_provider_temporal.ts # update_temporal_join — the temporal join section, written
    │                     # anew from the choices per input
    ├── composite_provider_update.ts # bw_update_composite_provider — add_field, remove_field
    ├── component_copy.ts # bw_copy_query_component — a reusable component under a new name;
    │                     # bw_generate_query — regenerate the runtime object (comp/generate)
    ├── component_folders.ts # bw_get_key_figure_folders, bw_update_key_figure_folders — the
    │                     # folder tree of the reusable key figures of a provider (comp/tree)
    ├── cp_components.ts  # bw_get_ckf, bw_get_rkf, bw_get_structure, bw_get_variable
    ├── cto.ts            # bw_change_package — package reassignment via /sap/bw/modeling/cto/write;
    │                     # bw_list_changeable_transports — transport state via cto/check
    ├── dataflow.ts       # bw_get_dataflow — transient data flow graph via /sap/bw/modeling/dmod/8TRANSIENT
    ├── datasource.ts     # bw_list_source_systems, bw_list_datasources, bw_get_source_system,
    │                     # bw_get_datasource, bw_preview_datasource,
    │                     # bw_list_remote_entities, bw_create_datasource,
    │                     # bw_change_datasource_delta, bw_set_datasource_fields
    ├── delete.ts         # bw_delete
    ├── elem_write.ts     # bw_create_ckf, bw_update_ckf, bw_update_rkf, bw_create_structure,
    │                     # bw_update_structure, bw_update_variable — the reusable query
    │                     # components, each on its own resource, written read-modify-write
    ├── dtp.ts            # bw_get_dtp, bw_get_dtps, bw_create_dtp, bw_run_dtp, bw_update_dtp, bw_set_dtp_filter_routine
    ├── hierarchy.ts      # bw_get_hierarchy, bw_create_hierarchy, bw_update_hierarchy,
    │                     # bw_delete_hierarchy — BW/4HANA data API, nodes as change log,
    │                     # each write in a logon of its own
    ├── infoarea.ts       # bw_get_infoarea, bw_create_infoarea, bw_move_object
    ├── infoobject.ts     # bw_get_infoobject, bw_create_infoobject, bw_update_infoobject
    ├── infoobject_properties.ts # general and query settings of bw_update_infoobject — plain
    │                     # edits of the document with the rules of the modeling tools; no I/O
    ├── infosource.ts     # bw_get_infosource, bw_create_infosource, bw_update_infosource
    ├── metadata_apd.ts   # the ANPR reader behind bw_read_metadata_tables: the analysis
    │                     # process XML in RSANT_PROCESS, parsed into nodes and edges and
    │                     # sorted into execution order; node-type catalogue by XML tag
    ├── metadata_infopackage.ts # the ISIP reader behind bw_read_metadata_tables: header
    │                     # (RSLDPIO), settings and selections (RSLDPSEL, named columns only —
    │                     # the table holds a password), routines (RSLDPRULE), chain usage
    │                     # (RSPCCHAIN) and load history (RSREQDONE + RSSELDONE)
    ├── metadata_chainlog.ts # the RSPCLOG reader behind bw_read_metadata_tables: run
    │                     # history (RSPCLOGCHAIN), the steps of one run (RSPCPROCESSLOG)
    │                     # and the last status per chain for a name pattern
    ├── metadata_reqmess.ts # errors of red InfoPackage requests for the ISIP and RSPCLOG
    │                     # readers: E and A messages (RSMONMESS) with their text (T100)
    │                     # and the file a request read (RSSELDONE)
    ├── conversion_type.ts # bw_get_conversion_type, bw_create_conversion_type — currency
    │                     # translation (CTRT) and unit conversion types (UOMT): shell POST, then
    │                     # PUT on /a, saved active
    ├── metadata_planning.ts # the planning readers behind bw_read_metadata_tables: PLSE
    │                     # (RSPLF_SRV* — function type, exit class, characteristic usage,
    │                     # conditions, parameter tree built from the type's declaration),
    │                     # PLSQ (RSPLS_SEQUENCE*), PLCR (RSPLS_CR_*) and PLDS (RSPLS_DS_*,
    │                     # the only route to data slices on any platform)
    ├── metadata_sql.ts   # ADT DataPreview access shared by the metadata readers: statement
    │                     # execution with CSRF, connection and cold-session retry, row parsing, IN-list
    │                     # batching, timestamp formatting
    ├── metadata_tables.ts # bw_read_metadata_tables — the dispatcher, and the readers for TRFN,
    │                     # DTPA, the classic providers (ODSO, CUBE, MPRO) and RSPC, for systems
    │                     # that publish no REST resource for them; a cube or DSO also reports
    │                     # its load history (RSSTATMANPART + RSBKREQUEST), a chain its steps
    │                     # and dependencies resolved into execution order
    ├── logon_user.ts     # the logon user of the system, written as the responsible of new objects
    │                     # when BW_USER is not set (destination, principal propagation)
    ├── openhub.ts        # bw_get_open_hub, bw_create_open_hub, bw_update_open_hub
    ├── planning.ts       # bw_get_aggregation_level, bw_create_aggregation_level,
    │                     # bw_update_aggregation_level, bw_get_planning_properties,
    │                     # bw_get_planning_sequence, bw_get_planning_function
    ├── planning_filter_write.ts # bw_create_planning_filter, bw_update_planning_filter — the filter as a
    │                     # query document: creation lock on the component enqueue, shell POST,
    │                     # then lock and PUT on /filter/{name}/a
    ├── planning_sequence_write.ts # bw_create_planning_sequence, bw_update_planning_sequence — shell POST
    │                     # under a creation lock, then the steps with a PUT on /plsq/{name}/a in a
    │                     # session of its own
    ├── planning_function_write.ts # bw_create_planning_function, bw_update_planning_function —
    │                              # lock/PUT/unlock on /plse/{name}/a, saved active
    ├── process_chain_monitor.ts # bw_list_process_chain_runs, bw_get_process_chain_run_detail,
    │                            # bw_list_process_chain_last_status — OData-based monitoring
    ├── process_chain_run.ts # bw_start_process_chain — asynchronous start through the BW/4HANA
    │                        # Cockpit monitoring API, then the run status by log ID;
    │                        # bw_restart_process_chain_step — "Repeat" of a failed step
    │                        # through the BW4_PCM_SRV function import ChainProcessRestart
    ├── processchain.ts   # bw_get_process_chain — reads RSPC via bw4 API; auto-fetches variant details per step
    ├── processchain_write.ts # bw_create_process_chain, bw_update_process_chain,
    │                         # bw_activate_process_chain, bw_append_process_chain_dtp,
    │                         # bw_swap_process_chain_dtp, bw_add_process_chain_error_links,
    │                         # bw_add_process_chain_program, bw_add_process_chain_plswitch,
    │                         # bw_create_decision_variant,
    │                         # bw_add_process_chain_edge, bw_remove_process_chain_edge,
    │                         # bw_remove_process_chain_step — BW4 Cockpit REST API
    │                         # (create/update support ADSOACT and ADSOREM inline variants;
    │                         # ABAP and PLSWITCHL/PLSWITCHP are added in place)
    ├── processvariant.ts # bw_get_process_variant — generic variant detail reader for all 93 process types
    ├── program_variant.ts # bw_get_program_variant — values of an ABAP report variant, decoded from the
    │                      # compressed data clusters in VARI (values and catalogue) through DataPreview;
    │                      # also feeds the program steps of both process chain readers
    ├── push.ts           # bw_push_data, bw_get_push_schema
    ├── query.ts          # bw_get_query — full query definition parser (variables, layout, CKFs, RKFs, exceptions);
    │                     # bw_create_query — create empty or as a full copy (copy_from)
    ├── query_update.ts   # bw_update_query_layout, bw_update_query_filter,
    │                     # bw_update_query_key_figures, bw_update_query_settings
    ├── query_reusable_filter.ts # the reusable filter a query uses: the filter as an element inside
    │                     # the query's own filter, and the links from the query's selections to it
    ├── query_check.ts    # bw_check_query_component — consistency check of a query or reusable
    │                     # component, and the note about linked copies after a change
    ├── query_characteristic.ts # bw_update_query_characteristic — per-characteristic display and
    │                     # access properties of the rows/columns/free areas
    ├── query_cells.ts    # bw_update_query_cells — reference, formula and help cells of a query
    │                     # with two structures (Qry:gridCells / Qry:helpCells)
    ├── query_exceptions.ts # bw_update_query_exceptions — exceptions (Qry:exceptions) of a query
    ├── query_conditions.ts # bw_update_query_conditions — conditions (Qry:conditions) of a query
    ├── query_cleanup.ts  # embedded components nothing refers to any more, dropped on every save
    ├── query_priorities.ts # Qry:priorities — which setting applies where two structures meet
    ├── query_runtime.ts  # runtime properties of a query, checked against rules/qprops
    ├── query_conversion.ts # currency translation and unit conversion of structure members, checked against the provider's conversion types
    ├── reporting.ts      # bw_query_data, bw_get_filter_values — BICS reporting endpoint (/sap/bw/modeling/comp/reporting)
    ├── query_statistics.ts # bw_query_statistics and bw_query_data with_statistics — RSDDSTAT* through
    │                     # ADT DataPreview; every statement fixed, escaped and within 255 characters
    ├── remodeling.ts     # bw_list_remodeling_requests, bw_get_remodeling_request,
    │                     # bw_run_remodeling — remodeling monitor via the bw4 manage API
    ├── repository.ts     # bw_list_contents
    ├── sap_messages.ts   # message long texts, program locations of runtime errors and step logs,
    │                     # shared by the chain monitor and the write tools
    ├── request_monitor.ts # bw_list_requests, bw_get_request, bw_activate_request — RSPM request monitor / data activation via the bw4 manage API
    ├── rkf_create.ts     # bw_create_rkf — create a reusable Restricted Key Figure (ELEM) via comp/enq + /rkf/<name>/a
    ├── roles.ts          # bw_get_roles, bw_get_role_queries, bw_get_query_roles, bw_set_query_roles
    ├── search.ts         # bw_search, bw_xref
    ├── system_profile.ts # bw_system_profile — platform, published endpoint groups and the two
    │                     # preconditions (Accept-header handling, ADT DataPreview access)
    ├── transport.ts      # bw_create_transport_task, bw_move_transport_objects,
    │                     # bw_reassign_transport_task — ADT transport organizer
    ├── variable.ts       # bw_create_variable — create a reusable Variable (ELEM) via comp/enq +
    │                     # /variable/<name>/a
    └── transformation.ts # bw_get_transformation, bw_create_transformation,
                          # bw_update_transformation, bw_set_transformation_routine,
                          # bw_set_transformation_expert_routine,
                          # bw_set_transformation_routine_fields, bw_delete_transformation_routine,
                          # bw_set_transformation_runtime
```

---

## Complete BW/4HANA Modeling REST API Reference

Full endpoint list from BW/4HANA discovery — **47 workspaces, 130+ endpoints**.

The media types below are the compiled-in fallbacks. At runtime the values advertised by
the connected system's `/sap/bw/modeling/discovery` replace them, including when that
system serves a lower resource version than the fallback.

### Core Modeling Objects

| BW Object | Endpoint | Media Type |
|---|---|---|
| aDSO | `/sap/bw/modeling/adso/{adsonm}` | `adso-v1_7_0+xml` |
| InfoObject | `/sap/bw/modeling/iobj/{infoobject}` | `infoobject-v2_2_0+json` |
| CompositeProvider | `/sap/bw/modeling/hcpr/{hcprnm}` | `hcpr-v1_15_0+xml` |
| CompositeProvider from template | `/sap/bw/modeling/hcpr/{hcprnm}?copyFromObjectName={template}&copyFromObjectType=HCPR` | `hcpr-v1_15_0+xml` |
| InfoProvider as composite input | `/sap/bw/modeling/infoprov/{name}/a?view=dt` | `iprov-v1_14_0+xml` |
| Open ODS View | `/sap/bw/modeling/fbp/{fbpnm}` | `fbp-v1_0_0+xml` |
| InfoSource | `/sap/bw/modeling/trcs/{trcsnm}` | `trcs-v1_0_0+xml` |
| Transformation | `/sap/bw/modeling/trfn/{trfnnm}` | `trfn-v1_0_0+xml` |
| Transformation Formula Tokens | `/sap/bw/modeling/trfn/formula/tokens` | `trfn.formulatokens-v1_0_0+xml` |
| Currency/Unit Conversion Types | `/sap/bw/modeling/comp/conv?template=TRFN` | `application/xml` |
| DataSource | `/sap/bw/modeling/rsds/{datasource}/{logsys}` | `rsds-v1_1_0+xml` |
| Aggregation Level | `/sap/bw/modeling/alvl/{alvlnm}` | `alvl-v1_0_0+xml` |
| Semantic Group | `/sap/bw/modeling/segr/{segrnm}` | `segr-v1_0_0+xml` |
| InfoArea | `/sap/bw/modeling/area/{objectname}` | `area-v1_1_0+json` |
| Source System | `/sap/bw/modeling/lsys/{sourcesystem}` | `lsys-v1_1_0+xml` |
| Open Hub Destination | `/sap/bw/modeling/dest/{destnm}` | `dest-v1_0_0+xml` |
| Document Store App | `/sap/bw/modeling/doca/{docanm}` | `doca-v1_0_0+xml` |
| HANA View as InfoProvider | `/sap/bw/modeling/hana/repository/{package}/{name}` | `hanv-v1_0_0+xml` |
| BW Hierarchy | `/sap/bw/modeling/hier/{hiernm}` | `hier-v1_0_0+xml` |
| Application Component | `/sap/bw/modeling/apco/{name}/{logsys}` | `apco-v1_0_0+xml` |
| Characteristic Relationship | `/sap/bw/modeling/plcr/{name}` | `plcr-v1_0_0+xml` |

### Process Chain & DTP Objects

| BW Object | Endpoint | Media Type |
|---|---|---|
| DTP | `/sap/bw/modeling/dtpa` | `dtp_load-v1_0_0+json` |
| Process Chain | `/sap/bw/modeling/rspc` | `application/vnd.sap.bw4.modeling.processchain-v1_0_0+json` (bw4 namespace) |
| Process Variant Detail | `/sap/bw4/v1/modeling/processtypes/{type}/variants/{name}/m` | `application/vnd.sap.bw4.modeling.processtypes+json` (Accept: `*/*`) |
| Process Types Discovery | `/sap/bw4/v1/modeling/processtypes` | `application/vnd.sap.bw4.modeling.processtypes+json` |
| Process Variant | `/sap/bw/modeling/rspv` | `rspv-v1_0_0+json` |
| Process Type | `/sap/bw/modeling/rstp` | `type-v1_0_0+json` |
| Process Trigger | `/sap/bw/modeling/rspt` | `trigger-v1_0_0+json` |
| Process Interrupt | `/sap/bw/modeling/rspi` | `interrupt-v1_0_0+json` |
| Process Event | `/sap/bw/modeling/even` | `event-v1_0_0+json` |
| HANA Analysis Process | `/sap/bw/modeling/haap` | `hanaanalysisprocess-v1_0_0+json` |
| Dataflow | `/sap/bw/modeling/dmod` | `dmod-v1_0_0+xml` |
| Dataflow Copy | `/sap/bw/modeling/dmodcopy` | `dmodcopy-v1_0_0+xml` |

### Query Designer Objects

| BW Object | Endpoint | Media Type |
|---|---|---|
| BW Query | `/sap/bw/modeling/query/{compid}/{objvers}` | `query-v1_11_0+xml` |
| BW Variable | `/sap/bw/modeling/variable/{compid}/{objvers}` | `variable-v1_10_0+xml` |
| BW Variable — component lock (create) | `/sap/bw/modeling/comp/enq/{compid}` | `query-v1_11_0+xml` |
| Restricted Key Figure | `/sap/bw/modeling/rkf/{compid}/{objvers}` | `rkf-v1_10_0+xml` |
| Calculated Key Figure | `/sap/bw/modeling/ckf/{compid}/{objvers}` | `ckf-v1_10_0+xml` |
| Filter Component | `/sap/bw/modeling/filter/{compid}/{objvers}` | `filter-v1_9_0+xml` |
| Structure Component | `/sap/bw/modeling/structure/{compid}/{objvers}` | `structure-v1_9_0+xml` |
| Reporting | `/sap/bw/modeling/reporting` | `bicsrequest-v1_1_0+xml` |

### Conversion & Planning Objects

| BW Object | Endpoint | Media Type |
|---|---|---|
| Currency Translation Type | `/sap/bw/modeling/ctrt/{objname}` | `ctrt-v1_0_0+xml` |
| Unit Conversion Type | `/sap/bw/modeling/uomt/{objname}` | `uomt-v1_0_0+xml` |
| Key Date Derivation Type | `/sap/bw/modeling/thjt/{objname}` | `thjt-v1_0_0+xml` |
| Data Slices | `/sap/bw/modeling/plds/{pldsnm}` | `plds-v1_0_0+xml` |
| Planning Functions | `/sap/bw/modeling/plse/{plsenm}/a` (read; lock, PUT and unlock on the same path — the PUT saves active) | `plse-v2_0_0+xml` |
| Planning Sequence | `/sap/bw/modeling/plsq/{plsqnm}/a` (create: lock with activity_context CREA, POST the shell, unlock; lock, PUT the steps, unlock — in a fresh session, as the next lock after a PUT in the same session answers HTTP 500; delete: lock DELE, DELETE, unlock on the same path) | `plsq-v1_0_0+xml` |
| Planning Function Type | `/sap/bw/modeling/plst/{plstnm}/a` (read with the planning function) | `plst-v1_0_0+xml` |
| Currency Translation Type | `/sap/bw/modeling/ctrt/{name}` (create: lock with activity_context CREA, POST the shell, unlock; lock, PUT on `/a`, unlock — saved active) | `ctrt-v1_0_0+xml` |
| Unit Conversion Type | `/sap/bw/modeling/uomt/{name}` (as for a currency translation type) | `uomt-v1_0_0+xml` |
| Planning Filter | `/sap/bw/modeling/filter/{name}/a` (a query document whose main component is the filter; create: compexist for the component id, lock on `/comp/enq/{name}` with CREA, POST the shell, unlock; change: lock, PUT, unlock; delete: lock DELE, DELETE, unlock) | `filter-v1_9_0+xml` |

### Business Process Flow Endpoints

BPC Business Process Flows use the services of the BPC web client, not `/sap/bw/modeling`. All of them answer HTTP 200 for failures as well.

| Operation | Endpoint |
|---|---|
| Templates, process instances, activity instances | `POST /sap/bw/ina/GetResponse` — body `{"Analytics":{"Modeling":{"Action":…,"Appset_id":…,"What":"TMPL"\|"INST"\|"ACTY",…}}}`, keys sorted on every level |
| Workspace of an activity: read | `GET /sap/bw/cs/ps/{environment}/{resourceId}?conn_type=pak&action=get_details` |
| Workspace: save (the whole resource goes back) | `POST /sap/bw/cs/ps/{environment}/{resourceId}?conn_type=pak&action=update_details` |
| Workspace: create | `PUT /sap/bw/cs/ps/{environment}?conn_type=pak&action=create` |
| Variables of a workbook (`type=00`) or query (`type=01`) | `GET /sap/bw/cs/subrest?conn_type=pak&subrest=aoreport&action=get_variables&object_name={name}&type={type}` |
| Registered web applications and their parameters | `GET /sap/bw/cs/subrest?conn_type=pak&subrest=web_application&action=get_sem_alias` / `…&action=get_alias_params&role={role}&instance={instance}&contentKey={key}` |

### Infrastructure Endpoints

| Purpose | Endpoint |
|---|---|
| **Activation** | `POST /sap/bw/modeling/activation` |
| **Check (pre-activation)** | `POST /sap/bw/modeling/checkruns` — same body as the activation, nothing is generated (`bw_check`) |
| Value conversion (internal ↔ external) | `POST /sap/bw/modeling/is/values/valueInputConversion` — partition bounds of an aDSO, with overlap and range checks |
| aDSO feature switches | `GET /sap/bw/modeling/adso/{adsonm}/configuration` — what the system offers for this aDSO (dynamic partitioning, …) |
| ABAP syntax check (ADT) | `POST /sap/bc/adt/checkruns?reporters=abapCheckRun` (DTP filter routine gate) |
| ELEM component enqueue (lock/unlock) | `POST /sap/bw/modeling/comp/enq/{compid}?action=lock\|unlock` (RKF/Query create) |
| Validation | `GET /sap/bw/modeling/validation?objectType=...&objectName=...` |
| Move objects | `POST /sap/bw/modeling/move_requests` |
| BW Transport | `/sap/bw/modeling/cto` |
| Change package (CTO write) | `POST /sap/bw/modeling/cto/write?package=...&corrnum=...&simulate=false` |
| Transport organizer (ADT) | `POST /sap/bc/adt/cts/transportrequests/{request}/tasks`, `POST …/{task}/moveobjects`, `POST …/{task}/reassign` |
| Jobs | `/sap/bw/modeling/jobs` |
| BW Content (install) | `/sap/bw/modeling/bwcontent/installation` |
| Component Refactor | `/sap/bw/modeling/comprefactor` |
| Data Privacy | `/sap/bw/modeling/dpp/fields` |
| BW Utils | `/sap/bw/modeling/utils` |
| Bucket services | `/sap/bw/modeling/bucket` |
| Query replication | `/sap/bw/modeling/compreplication` |
| Linked copies of a query component | `GET /sap/bw/modeling/compreplication/repdeps/{name}?isuid=false` |
| Check of a query component | `GET /sap/bw/modeling/comp/checkrepair/{name}` |

### Process Chain Authoring Endpoints (BW4 Cockpit API)

| Purpose | Endpoint |
|---|---|
| Create / list process chains | `POST / GET /sap/bc/http/sap/bw4/v1/modeling/processchains` |
| Read / update a chain | `GET / PUT /sap/bc/http/sap/bw4/v1/modeling/processchains/{name}` |
| Activate a chain | `POST /sap/bc/http/sap/bw4/v1/modeling/processchains/{name}/activate` |
| Start a chain (asynchronous) | `POST /sap/bc/http/sap/bw4/v1/monitoring/processchains/{name}/start` |
| Status of a run | `GET /sap/bc/http/sap/bw4/v1/monitoring/processchainlogs/{logid}/status` |
| Transport pre-check | `POST /sap/bc/http/sap/bw4/v1/modeling/transports/validateobject` |
| Planning-enabled aDSOs (value help of the planning mode switch step) | `GET /sap/bc/http/sap/bw4/v1/modeling/datastores?planningmode=true&searchterm={name}` (`Accept: */*`) |

### Process Chain Monitoring Endpoints (OData)

| Purpose | Endpoint |
|---|---|
| Execution runs | `GET /sap/opu/odata/sap/RV_C_PCMLOG_CDS/Rv_C_PcmLog` |
| Last status per chain | `GET /sap/opu/odata/sap/RV_C_PCMPROCESSCHAIN_CDS/Rv_C_PcmProcessChain` |
| Run steps | `GET /sap/opu/odata/sap/BW4_PCM_SRV/ChainProcessSet` |
| Run messages | `GET /sap/opu/odata/sap/BW4_PCM_SRV/ChainProcessLogSet` |
| Status code texts | `GET /sap/opu/odata/sap/RV_C_PCMLOG_CDS/Rv_I_Rsvpcm_State` |

### Hierarchy Endpoints

The BW/4HANA data API, the service behind the hierarchy maintenance app. Every request, a GET
included, needs `Content-Type: application/json` and `Accept: */*` — anything else is answered 415.
The CSRF token comes from `GET /sap/bc/http/sap/bw4/v1/system/ping`.

| Purpose | Endpoint |
|---|---|
| Hierarchies of a characteristic | `GET /sap/bc/http/sap/bw4/v1/data/infoobjects/{iobj}/hierarchies` |
| Header, texts, levels | `GET /sap/bc/http/sap/bw4/v1/data/hierarchies/{hieid}/versions/{A\|M}` |
| Nodes | `GET /sap/bc/http/sap/bw4/v1/data/hierarchies/{hieid}/versions/{A\|M}/content?depth=99` |
| Create (header) | `POST /sap/bc/http/sap/bw4/v1/data/hierarchies` — `{oHiesel, aHietext, oHiedir}` |
| Save header | `PUT .../versions/{A\|M}` with `If-Match` — on the active version this opens the revised one |
| Save nodes | `PUT .../versions/M/content` with `If-Match` — a change log, see below |
| Activate | `POST .../versions/M/activate` |
| Delete | `DELETE .../versions/{A\|M}` |

**Nodes are written as the app's change log.** Each node is first inserted (`ACTION: "I"`) without
child and next links, then changed (`"C"`) to its final links; removed nodes are `"D"` records. Node
ids, levels and links are plain numbers. A tree sent as finished rows with zero-padded ids was not
rejected — it kept the handler running in its work process until it was cancelled.

**Each write runs in a logon of its own, ended afterwards.** Creating a hierarchy leaves an
enqueue on `RSHIEDIR` that the API does not release, and that closing the session context
(`sap-sessioncmd=close`) does not release either; only the end of the logon does. Left in place, the
hierarchy stays locked for every other session until the logon times out. A separate logon keeps
the logoff from ending the session the modeling calls run in. In cookie mode there is no logon of the
server's own to end, so the logoff is skipped there.

### Runtime / Request Monitor Endpoints

| Purpose | Endpoint |
|---|---|
| Run (execute) a DTP | `POST /sap/bw/modeling/dtpa/executerun` |
| List load requests | `GET /sap/bc/http/sap/bw4/v1/manage/requests` |
| Request header | `GET /sap/bc/http/sap/bw4/v1/manage/requests/{tsn}/{storage}` |
| Request DTP information | `GET /sap/bc/http/sap/bw4/v1/manage/requests/{tsn}/{storage}/datatransferprocessinformation` |
| Request process steps | `GET /sap/bc/http/sap/bw4/v1/manage/processes?request={tsn}&storage={storage}` |
| Request message log | `GET /sap/bc/http/sap/bw4/v1/manage/processes/{tsn}/logs` |
| Activate loaded data (DSO request activation) | `POST /sap/bc/http/sap/bw4/v1/manage/requests/{tsn}/{storage}/activate` |
| aDSO runtime state (planning mode) | `GET /sap/bc/http/sap/bw4/v1/manage/datastores/{adso}` |
| Switch an aDSO between planning and loading | `POST /sap/bc/http/sap/bw4/v1/manage/datastores/{adso}/switchplanningmode` |
| Selective deletion of aDSO data (simulate or delete) | `POST /sap/bc/http/sap/bw4/v1/manage/datastores/{adso}/deletedata` with `operation` 2 |
| Empty an aDSO (all tables and requests) | `POST /sap/bc/http/sap/bw4/v1/manage/datastores/{adso}/deletedata` with `operation` 1 |
| Status domain texts | `GET /sap/bc/http/sap/bw4/v1/system/domains/{domain}/texts` |

### Repository & Search Endpoints

| Purpose | Endpoint |
|---|---|
| **BW Search** | `GET /sap/bw/modeling/repo/is/bwsearch` |
| **Cross-reference / Where-used** | `GET /sap/bw/modeling/repo/is/xref` |
| InfoProvider tree | `GET /sap/bw/modeling/repo/infoproviderstructure/{type}/{name}` |
| DataSource tree | `GET /sap/bw/modeling/repo/datasourcestructure/{type}/{name}` |
| Node path resolver | `GET /sap/bw/modeling/repo/nodepath` |
| Application log | `GET /sap/bw/modeling/repo/is/applicationlog` |
| System capabilities | `GET /sap/bw/modeling/repo/is/systeminfo` |
| BW Content structure | `GET /sap/bw/modeling/repo/bwcontentstructure` |
| Virtual folders | `GET /sap/bw/modeling/repo/virtualfolders/contents` |
| Planning view | `GET /sap/bw/modeling/repo/is/planning_view` |

### Value Help Endpoints

| Purpose | Endpoint |
|---|---|
| Component value validator | `/sap/bw/modeling/comp/validator` (RKF restriction value → internal key) |
| Hierarchy as the query editor reads it | `/sap/bw/modeling/comp/hierarchy?characteristic=…&hierarchy=…&iprov=…&members=true` (text node, value with its subtree or value alone, internal and external key — node restrictions in query structures) |
| InfoObjects | `/sap/bw/modeling/is/values/infoobject` |
| InfoProviders | `/sap/bw/modeling/is/values/infoprovider` |
| DataSources | `/sap/bw/modeling/is/values/datasources` |
| Source Systems | `/sap/bw/modeling/is/values/sourcesystem` |
| InfoAreas | `/sap/bw/modeling/is/values/infoareas` |
| Queries | `/sap/bw/modeling/is/values/queries` |
| DSO Names | `/sap/bw/modeling/is/values/dsonames` |
| Characteristics | `/sap/bw/modeling/is/values/characteristics` |
| Characteristic Hierarchies | `/sap/bw/modeling/is/values/characteristichiers` |
| InfoObject Hierarchies | `/sap/bw/modeling/is/values/infoObjectHierarchies` |
| Aggregation Levels | `/sap/bw/modeling/is/values/aggregationlevel` |
| Conversion Routines | `/sap/bw/modeling/is/values/conversionroutine` |
| HANA Remote Sources | `/sap/bw/modeling/is/values/hana_remotesources` |
| HANA Entities | `/sap/bw/modeling/is/values/hanaentity` |
| ODP | `/sap/bw/modeling/is/values/odp` |
| ODP Context | `/sap/bw/modeling/is/values/odpcontext` |
| Open ODS Views | `/sap/bw/modeling/is/values/fbp` |
| Planable InfoProviders | `/sap/bw/modeling/is/values/planableinfoprovider` |
