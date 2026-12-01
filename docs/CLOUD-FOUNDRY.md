# Running on SAP BTP Cloud Foundry

The stdio server is single-user: whoever runs it supplies `BW_USER` / `BW_PASSWORD`, and
that is the identity BW sees. This guide covers the HTTP transport, which serves several
users over the network with OAuth at the front and a BTP destination at the back.

Nothing here changes stdio. `npm start` behaves exactly as before.

> **Setting this up for the first time?** Follow the step-by-step
> [Central Hosting Setup Guide](./CENTRAL-HOSTING-SETUP.md) — Cloud Connector, destination,
> CLI, push, roles, restart — and come back here for the topology, principal-propagation,
> and troubleshooting reference.

## Two topologies

Pick by how you configure the BTP destination:

| | **Shared technical user** | **Principal propagation** |
|---|---|---|
| Destination | `Authentication=BasicAuthentication` | `Authentication=PrincipalPropagation` |
| Env | — | `BW_PP_ENABLED=true` |
| BW sees | the destination's user, for everyone | each caller as themselves |
| Per-user control | MCP scopes only | MCP scopes **and** the user's own BW authorizations |
| Setup effort | destination only | Cloud Connector certificates + ABAP CERTRULE + ICM trust |

Start with the shared user to get the deployment working, then switch on principal
propagation. Both use the same image and the same role collections.

## 1. Roles

Three role collections ship in `xs-security.json`:

| Collection | Scope | Gets |
|---|---|---|
| **BW MCP Reader** | `read` | the 45 read tools — modelling objects, flows, routines, monitoring and query data |
| **BW MCP Analyst** | `analyst` | 14 reporting tools: run a query or a provider, and find and understand what to run. A subset of `read`, meant as a small client for business users rather than as a narrower permission |
| **BW MCP Developer** | `read` + `analyst` + `write` | all 83 |

A reader does not merely get errors from the write tools — they are filtered out of
`tools/list`, so the model never proposes a call that will be denied.

The split follows the HTTP verb each tool actually uses, not its name: `bw_query_data`
and `bw_preview_datasource` issue POSTs but only read, while `bw_unlock` sounds harmless
and mutates lock state. Anything not on the read list requires `write`, so a tool added
later is unavailable to readers until it is classified.

Under principal propagation the scope is only the first gate — BW still applies the
caller's own authorizations. Under a shared technical user the scope is the *only*
per-user control, which is worth weighing when handing out **BW MCP Developer**.

## 2. Deploy

XSUAA only ever redirects to this server's own `/oauth/callback`, which then forwards to
the client. Its `redirect-uris` list must therefore hold exactly that URL and nothing else:
no wildcard domains and no MCP client addresses. The repository's `xs-security.json` lists
a local development callback; copy it to a deployment-specific file and replace that entry
with `https://<app-route>/oauth/callback` before creating or updating the service. Use that
file wherever `xs-security.json` appears below.

```bash
cf create-service xsuaa        application bwmcp-xsuaa -c xs-security.json
cf create-service destination  lite        bwmcp-destination
cf create-service connectivity lite        bwmcp-connectivity   # on-premise BW only

npm ci && npm run build      # dist/ is what ships; .cfignore excludes src/
cf push                      # set BW_BTP_DESTINATION and BW_CLIENT in manifest.yml first
```

```bash
btp assign security/role-collection "BW MCP Developer" --to-user <email> --of-idp <idp>
```

Use the identity provider the application actually logs in through — on a subaccount with
a custom IAS tenant that is `sap.custom`, not `sap.default`. The wrong one fails with
`invalid_scope` and no other clue.

Point an MCP client at `https://<app-route>/mcp`. OAuth is discoverable, so that URL is
all a client needs: it finds the authorization server, registers itself, and sends the
user through the normal browser login.

Every new authorization first shows an approval page with the client's name and return
address, also when the user is already signed in through SSO. The name is chosen by the
client itself, so the return address is what to check; approve only a sign-in you started.
A token refresh or reconnect does not ask again. Keep one public URL for all clients: the
approval is bound to a cookie on that origin, and a proxy in front of the app must pass
`Cookie`, `Set-Cookie` and `Origin` through unchanged. When the app runs on several
instances, upgrade all of them together and restart any sign-in that was in progress.

## 3. Principal propagation

Only needed for per-user identity. The chain:

```
MCP client --XSUAA JWT--> this app --X-User-Token--> Destination service
   --SAP-Connectivity-Authentication--> Cloud Connector
   --short-lived X.509 in SSL_CLIENT_CERT--> BW  --CERTRULE--> ABAP user
```

**Cloud Connector**

1. **System certificate** — the connector's own TLS identity. Self-signed ones must have
   no Subject Alternative Names.
2. **CA certificate** — signs the per-user certificates; needs the `keyCertSign` usage.
   *A different certificate from the system one.* Configuring only the latter gives
   `IllegalStateException: No CA certificate available`.
3. **Principal Propagation** → subject pattern, e.g. `CN=${login_name}`, then
   **Generate Sample Certificate** — CERTRULE needs that file.
4. **Backend Trust Store** → add the CA of BW's own server certificate.
5. **Cloud to On-Premises → Principal Propagation → Synchronize**, and mark the identity
   provider **Trusted**. That list is empty by default.
6. **Access control entry**: Protocol HTTPS, *Allow Principal Propagation* ✓, Principal
   Type **X.509 Certificate**.
7. **Expose the resources** — a step separate from the system mapping, and easily missed:
   `/sap/bw/modeling`, `/sap/bw4`, `/sap/bc/http/sap/bw4`, `/sap/opu/odata/sap` and
   `/sap/bc/adt`, each with *Path and all sub-paths*. A mapping created earlier for ADT
   exposes only `/sap/bc/adt`. On classic BW (7.5) `/sap/bc/adt` is required: the
   metadata-table reads (`bw_read_metadata_tables`, parts of `bw_xref`) go through the ADT
   DataPreview service.

**ABAP**

8. **STRUST** → SSL server Standard → import the **issuer** of the system certificate.
9. `icm/trusted_reverse_proxy_<x> = SUBJECT="<subj>", ISSUER="<iss>"` — uppercase
   keywords; below kernel 7.53 the DN needs a blank after each comma even though the
   connector UI shows none. The older `icm/HTTPS/trust_client_with_issuer` /
   `..._with_subject` pair is for kernel ≤ 7.42, and **setting both variants means both
   are ignored** (SAP Note 2052899) — a silent, total loss of trust.
10. `icm/HTTPS/verify_client = 1`; the per-port `VCLIENT=` overrides it, and `VCLIENT=0`
    breaks propagation.
11. `login/certificate_mapping_rulebased = 1`, after migrating any USREXTID entries with
    `CERTRULE_MIG`.
12. **CERTRULE** → import the sample certificate, create the rule. It is
    **client-dependent**. Map to **Alias** or **E-Mail**, never **User Name** — ABAP user
    names are 12 characters and BTP identities are email addresses.
13. **SICF** → the BW paths must allow *Logon Through SSL Certificate*.
14. **SMICM** → Administration → ICM → Exit Hard → Global.

SNC is not involved — that is the RFC propagation path, not HTTPS.

## 4. The destination

| Property | Value |
|---|---|
| `Type` | `HTTP` |
| `URL` | `http://<cc-virtual-host>:<port>` for on-premise — **`http://`, see below** |
| `ProxyType` | `OnPremise` (via Cloud Connector) or `Internet` |
| `Authentication` | `PrincipalPropagation` or `BasicAuthentication` |
| `CloudConnectorLocationId` | only if several connectors serve the subaccount |

> **The `https://` trap.** SAP: *"the call from the cloud application must always use
> HTTP. If HTTPS is used, a 405 response will be returned."* An `https://` destination
> also makes the HTTP client tunnel with `CONNECT`, which drops the proxy and identity
> headers before the proxy sees them — so the 405 says nothing about the real cause. The
> Cloud Connector still reaches BW over HTTPS. The server rejects this configuration up
> front rather than letting you debug the 405.

## 5. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `502 Could not connect to BW (reference …)` | destination lookup or propagation failed | search the application log (`cf logs`) for the reference: the entry names the destination and the cause |
| Registration answers `400` with `redirect_uri is not allowed`, or an MCP client that worked before can no longer sign in | `BW_OAUTH_REDIRECT_STRICT=on` and the client's callback is not among the known ones, or the callback uses a scheme of its own | add the exact callback to `BW_OAUTH_REDIRECT_URIS` and restart; the client registers again on its next sign-in |
| Every MCP client has to sign in or be connected again after the service binding was recreated; Copilot Studio refuses the connection until it is created anew | the registrations were signed with the XSUAA client secret, which the new binding changed | connect the clients once more, and set `BW_OAUTH_SIGNING_SECRET` so that the next new binding keeps them |
| `403 Host not allowed` on `/mcp` | the request reached the server under a name it does not know, typically a custom domain or a further route | set `BW_PUBLIC_URL` to the address clients use, or add the name to `BW_ALLOWED_HOSTS` |
| `403 Origin not allowed` on `/mcp` | a browser-based client calls from an origin that is not listed | add the origin to `BW_ALLOWED_ORIGINS` |
| `invalid_grant … belongs to another client` when a client refreshes its token | the refresh token was issued before refresh tokens were bound to their client, or to a different client | sign in again once; the new refresh token is bound to the client |
| `429` from the OAuth endpoints for many users at once | the users share one address (gateway, company proxy) and its share is used up | raise `BW_OAUTH_RATE_LIMIT`, or name the gateway in `BW_OAUTH_GATEWAY_IPS` |
| `429 Too many requests` on `/mcp` | one user sent more requests in a minute than `BW_MCP_RATE_LIMIT` allows | wait a minute; raise the limit if agents legitimately work in larger bursts |
| 401 + basic-auth popup; ICM trace `intermediary is NOT trusted` | ICM stripped `SSL_CLIENT_CERT` | step 9 — missing, mistyped, lowercase keyword, wrong spacing, or both variants set |
| `403 Access denied to resource … expose the resource correctly in your cloud connector` | path not exposed | step 7 — a Cloud Connector message, not an authorization failure |
| `invalid_scope` at login, message `<xsappname>.<scope> is invalid` | the XSUAA instance predates a scope the app advertises — `xs-security.json` changed, the instance was not updated | `cf update-service bwmcp-xsuaa -c <deployment file>` with the exact callback kept in it, then log in again |
| `Malformed redirect URIs detected … [vscode://…, cursor://…]` on `create-service` / `update-service` | an older copy of `xs-security.json` lists IDE schemes, which XSUAA rejects as a whole | remove both entries and run the command again. They are not needed: XSUAA only ever redirects to this server's own `/oauth/callback`, which then forwards to the client |
| XSUAA refuses the login with a redirect URI error | the instance's `redirect-uris` does not hold this server's exact `https://<app-route>/oauth/callback` — the repository's local example was applied as is, or the route changed | put the exact callback into the deployment file and run `cf update-service` again. Do not widen the list with wildcards or client addresses |
| Approval page comes back, or the callback answers `400` after approving | the browser reached the app under a second route or custom domain, or a proxy dropped `Cookie`/`Origin` | use the one public URL everywhere; restart the sign-in from the client |
| `invalid_scope` at login, no scope named | role collection assigned under the wrong identity provider | re-assign with the right `--of-idp` |
| First call takes ~70 s | BW initializes each ICF handler on first use | expected; sub-second afterwards. `/health` does not touch BW |

Traces: SMICM → Goto → Trace → Level 2; Cloud Connector loggers to All/Debug. SAP guides:
KBA **3361376259** (propagation over HTTPS), **3367280** (401 / credential popup),
**3371621** (common ICM parameter mistakes).

## Environment variables

| Variable | Meaning |
|---|---|
| `BW_BTP_DESTINATION` | destination name (required for HTTP) |
| `BW_PP_ENABLED` | `true` to use principal propagation |
| `BW_CLIENT`, `BW_LANGUAGE` | as for stdio |
| `BW_CC_LOCATION_ID` | Cloud Connector location id, when several are connected |
| `BW_PUBLIC_URL` | advertised URL behind a reverse proxy |
| `BW_ALLOWED_ORIGINS` | origins of browser-based MCP clients, comma-separated. They receive CORS headers, and a request to `/mcp` that carries any other `Origin` is refused. Native clients and gateways send no `Origin` and need nothing here |
| `BW_ALLOWED_HOSTS` | further host names `/mcp` answers under, comma-separated. The advertised URL and the Cloud Foundry routes of the application are accepted without it; a custom domain that is not `BW_PUBLIC_URL` goes here |
| `BW_MCP_RATE_LIMIT` | MCP requests one user may send per minute; default `120`, `0` switches the limit off |
| `BW_OAUTH_RATE_LIMIT` | requests per address per 15 minutes on `/authorize`, `/token` and `/revoke`; default `300` |
| `BW_OAUTH_REGISTER_RATE_LIMIT` | client registrations per address per hour; default `60` |
| `BW_OAUTH_GATEWAY_IPS` | addresses of MCP gateways that stand in front of many users, comma-separated; they get twenty times the two limits above |
| `BW_OAUTH_REDIRECT_STRICT` | `off` (default) or `on`. By default an MCP client of any vendor can register: any `https` callback and any callback on the user's own machine (loopback) is accepted, and the approval page shows the user the address before anything is granted. `on` limits registration to the known callbacks — Claude, VS Code, Cursor, Copilot Studio, Mistral, loopback — and the ones in `BW_OAUTH_REDIRECT_URIS`; a client registered earlier with another callback can then no longer sign in |
| `BW_OAUTH_REDIRECT_URIS` | further known redirect URIs, comma-separated: the callbacks admitted in strict mode beside the built-in ones, and in either mode a callback with a scheme of its own. An entry names its host exactly; `*` and `**` are allowed in the path only, and an entry that breaks this stops the start |
| `BW_OAUTH_SIGNING_SECRET` | key the server signs registered client ids, their client secrets, the sign-in state and refresh tokens with; at least 32 characters, e.g. from `openssl rand -base64 48`. Without it the XSUAA client secret is used, which changes whenever the service binding is recreated, and every client then has to register again — clients that keep their client id, such as Copilot Studio, have to be connected again by hand. With it, registrations survive a new binding. Setting it for the first time, or changing it, withdraws every registration once. Give it to the application as a secret (`cf set-env` or a user-provided service), never in `manifest.yml` in a repository; all instances of one deployment need the same value |
| `BW_TLS_VERIFY` | `off` switches off the certificate check for a BW system reached over HTTPS directly; prefer `NODE_EXTRA_CA_CERTS` with the system's certificate authority. Not involved on the Cloud Connector route |
| `BW_TRUST_PROXY_HOPS` | proxy hops trusted for the client address the OAuth rate limits key on; default `2` on Cloud Foundry (load balancer and CF router), `0` elsewhere. Raise it only for a further proxy that overwrites `X-Forwarded-For` — a value too high lets a client choose its own address |
| `BW_MCP_SERVER_NAME` | server name in the MCP handshake (default `bw-modeling-mcp`); make it unique per instance |
| `BW_MCP_SYSTEM_LABEL` | free-text system label (e.g. `AP4 (BW production, read-only)`) shown at the top of the server instructions |
| `BW_PLATFORM` | `auto` (default), `classic`, `bw4` — platform detection for the tool surface; `classic` forces the classic verdict, `bw4` turns the filter off |

With `BW_PP_ENABLED=true` the server refuses to start if `BW_USER`, `BW_PASSWORD` or
`BW_COOKIE_FILE` is also set: BW ties a session to whoever opened it, so one leftover
shared credential would silently override every per-user identity.
