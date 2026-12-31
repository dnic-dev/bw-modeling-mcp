# What's New — Release Archive

The **latest** release highlights live in the [README](README.md#-whats-new).
This file archives the "What's New" notes of all **earlier** releases, newest first,
so the README stays focused on the current version.

For the complete, structured change history see [CHANGELOG.md](CHANGELOG.md).

---

## What's New — v2.3.0 · Deep Query Modeling

Queries and their reusable components can now be modeled in the depth the modeling tools
offer: everything a filter, a structure member, a cell, an exception or a variable can
hold is within reach, and `bw_get_query` shows all of it. Nothing changes in the
configuration.

### 🔎 Queries

- **Filter** — default values next to the fixed filter, comparison operators, intervals
  with bounds from variables and an offset, hierarchy nodes and node variables. A query
  can use a reusable filter, drop it again, or save its own filter as one
- **Structure members** — restrictions by variables with operator and offset, constant
  selection per characteristic, currency translation and unit conversion, highlighting,
  technical names, cumulation direction, delta disaggregation, and the formula operators
  `LEAF`, `SCAL` and `VECT`
- **Conditions** — the new operation `update_conditions` keeps only the rows or columns
  whose values meet a comparison or a ranking such as the ten largest
- **Cells and exceptions** — selection cells on an intersection, every member property
  on a cell, priorities between the two structures; exceptions narrowed per
  characteristic and shown in characteristic cells
- **Layout and characteristics** — place and move elements without losing their
  settings, display attributes, filter value selection, and a hierarchy that comes from
  variables
- **Settings** — key date, zero suppression mode, remote access and the runtime
  properties (read mode, cache, operations in SAP HANA and the rest), checked against
  the value rules of the system
- **Generate** — `bw_activate` with operation `generate_query` regenerates the runtime
  object of a query (BW/4HANA)

### Reusable components

- **Restricted and calculated key figures** — a restricted key figure on another
  reusable key figure, restrictions with variables and hierarchy nodes, display and
  planning properties, and the folders they are filed under
- **Structures** — formula and selection members, saving a query structure as a reusable
  one, and turning a reusable structure back into one of the query's own
- **Filters** — reusable filters on any InfoProvider, not only on aggregation levels
- **Variables** — default values, default hierarchy and default node, characteristic
  value variables replaced from another variable, formula variables by replacement path
- **Copy** — `copy_component` saves a key figure, structure, variable or filter under a
  new name

### Also in this release

- **Key figures** — `bw_update_infoobject` changes the type of an existing key figure,
  for example a number into an amount
- **No leftovers** — a variable whose last use is removed leaves the query with it, and
  a property set on a member holds against the other structure
- **Changed** — `access_type` of `update_characteristic` now sets the access type for
  result values; the value help in new lines has its own parameter
- **Tool surface** — 23 focused tools as before, 185 operations instead of 180

Details: [CHANGELOG.md](CHANGELOG.md).

---

## What's New — v2.2.0 · BPC Business Process Flows

The server reaches into embedded BPC for the first time: the process templates of a
Business Process Flow and the instances running on them. Queries gain a consistency
check and their planning settings. Nothing changes in the configuration, and no existing
tool changes its behaviour.

### 🧭 Business Process Flows

- **Read a template in full** — activities with driving dimension and members, the
  workspace of each activity, and what every action opens: workbook, query or web
  application, with the variables it prefills from the context. An action that passes no
  context is listed as a warning
- **Change templates** — the new tool `bw_write_bpf` creates and copies templates, creates
  a new version, validates and activates, and maintains activities and their actions. For a
  workbook or query action it reads the variables itself and builds the assignment. A
  released template is only changed through a new version
- **Run process instances** — the new tool `bw_run_bpf` creates an instance, assigns
  performers and reviewers, starts, suspends, resets, finalizes and archives it, and
  completes, reopens, approves and rejects its activities. Every action is checked against
  the status first and read back afterwards
- **Monitor** — process monitor, the instances of a template, the to-do list of the calling
  user and the activities that can be reopened

The Business Process Flow tools use the services of the BPC web client for BW/4HANA and
are not offered on SAP BW 7.5.

### Queries

- **Consistency check** — `bw_read` with type `query_check` runs the check of the modeling
  tools on a query or a reusable component: elements that are referenced but not stored,
  inconsistent entries, and whether the component is linked with copies on other providers
- **Planning switches and variable order** — `bw_update_query_settings` sets input mode, new
  lines and disaggregation, and the order of the variables on the variable screen
- **Create in a package** — `bw_create_query` takes a package and a transport request

### Also in this release

- **Namespaces** — objects with a namespaced name (`/NS/OBJECT_NAME`) work as inputs of a
  CompositeProvider, as process chains, as attributes and compounding parents of an
  InfoObject, and under aggregation levels and planning objects
- **Hosted server** — with `BW_OAUTH_SIGNING_SECRET` set, client registrations and refresh
  tokens survive a recreated XSUAA binding
- **Security policy** — `SECURITY.md` says how to report a vulnerability and which versions
  receive fixes
- **Tool surface** — 23 focused tools instead of 21, 180 operations instead of 137

Details: [CHANGELOG.md](CHANGELOG.md).

---

## What's New — v2.1.1 · Fixes for Query Texts and Reference Characteristics

A maintenance release on top of v2.1.0, whose highlights follow below. No tool was added
and nothing changes in the configuration.

- **Query edits keep element texts** — editing a query, a reusable structure, a calculated
  or restricted key figure or a variable in a logon language that lacks some of its texts
  no longer marks those elements as having no text. The object is then read and saved in
  its master language, and the result says so (#56)
- **Reference characteristics** — `bw_create_infoobject` with `referenced_infoobject`
  creates the characteristic as a reference; before, it was created on its own (#58)
- **CompositeProviders** — descriptions of fields without an InfoObject are kept, navigation
  attributes work over SAP HANA view inputs and on fields with a unique name, and a mapping
  with an unknown key is refused
- **Why a load failed, on SAP BW 7.5** — the load history of an InfoPackage and a red
  process chain run show the error messages of each red InfoPackage request and the file
  it read (#54)

Details: [CHANGELOG.md](CHANGELOG.md).

---

## What's New — v2.1.0 · Security Hardening and Deeper Modeling

Two directions again: the server checks more before it acts — the certificate of the BW
system, every tool call, every request it sends — and the modeling tools reach further
into CompositeProviders and transformations.

### Before you update

Most installations need no change. Two points can stop a setup that worked before:

- **The certificate of the BW system is verified.** A system whose certificate comes from an
  in-house certificate authority needs `NODE_EXTRA_CA_CERTS` pointing at a PEM file with that
  authority; a system with a self-signed certificate needs `BW_TLS_VERIFY=off`. Without it
  the connection is refused, and the error names the reason
- **On the hosted server every user signs in again once.** A refresh token issued before the
  update is refused

### 🔒 Security

- **Verified connection to BW** — HTTPS connections check the server certificate, and every
  request is checked before it is sent: it stays on the BW system and on the path it was
  built for, whatever an object name contains
- **Tool calls are validated** — every call is checked against the published schema before
  its handler runs. A call that does not match is answered with the parameters at fault,
  and nothing reaches BW
- **Hardened hosted server** — the endpoint answers only under its own addresses and checks
  where a browser request comes from, refresh tokens belong to the client they were issued
  to, requests are limited per user, and errors leave out the backend address
- **Registration limited to known clients, if you want it** — with
  `BW_OAUTH_REDIRECT_STRICT=on` only the callbacks of known MCP clients and the ones you
  name are accepted. Without it an MCP client of any vendor registers as before, and the
  approval page shows the user where the sign-in returns to
- **Works behind an MCP gateway** — a confidential client may authenticate with
  `client_secret_basic`, and the limits of the OAuth endpoints are configurable, since a
  gateway puts every user behind one address

Details and every setting: [CHANGELOG.md](CHANGELOG.md) and
[docs/CLOUD-FOUNDRY.md](docs/CLOUD-FOUNDRY.md).

### BW/4HANA

**🧩 CompositeProviders, beyond one union or join**

- **Several view nodes** — a CompositeProvider can be built as a tree: a join inside a
  union, a projection or an aggregation above an input or on top (`insert_node`,
  `remove_node`). Every other action works on the node named in `node`
- **Temporal joins** — inputs are joined for the time their records are valid, with the
  validity of a time-dependent characteristic or a validity interval of an aDSO
  (`update_temporal_join`)
- **SAP HANA views as inputs** — a calculation, analytic or attribute view is added as
  `<package>::<view>`, and its mandatory input parameters become parameters of the
  CompositeProvider
- **Replace an input** — another provider takes the place of one input, and mappings,
  constants and join keys follow where the new provider has the fields (`replace_input`)
- **Join operators and node filters** — a join key pair can be compared with an operator
  other than equality, and a view node takes an SQL filter (`update_filter`)
- Fields can be renamed and described, and the currency or unit of a key figure comes
  along when it is mapped

**🔀 Transformations, the settings around the rules**

- **Rule groups** — new `bw_update_transformation_rule_group` adds, renames and removes
  rule groups, and `bw_update_transformation` changes the rule of a field in one group
- **Settings** — new `bw_update_transformation_settings` sets the switches of a
  transformation, per target field the conversion exit and the master data check, the
  grouping of the extraction, and the currency and unit handling
- **Lookups with a key date** — a lookup into time-dependent attributes reads by the date
  of the load, a fixed date or a date from a source field, and a lookup into a DataStore
  object says what happens when nothing is found
- **Conversion behind a formula or a routine** — a currency or unit conversion no longer
  needs a direct assignment
- The record mode rule of an ODP delta can be read and written, and the START routine takes
  its field list

**⛓️ DTPs and process chains**

- **A DTP through any number of transformations** — `bw_create_dtp` takes `trfn_names`, the
  whole path from source to target, and names the object where a path breaks before
  anything is created (#53)
- **A decision inserted into an existing chain** — new `bw_add_process_chain_decision` adds
  the step in place and leaves every other step as it is

### On every release (BW/4HANA and BW 7.5)

- **aDSO structure** — `update_structure` takes secondary indexes, hash partitioning,
  criteria, field groups and changes to plain fields. A renamed field keeps its data on
  BW/4HANA, where the tool writes the rule that carries it over
- **InfoSources** — `bw_update_infosource` changes fields, the key, the field order and the
  two switches of an InfoSource instead of only adding and removing fields

### Also in this release

- **InfoObjects** — the settings of a key figure (aggregation, exception aggregation, data
  type, decimals) and the general settings of a characteristic (data type, length,
  compounding, conversion routine, display) can be changed, a characteristic can be made
  usable as an InfoProvider, and unit and XXL InfoObjects can be created
- Fixed: a process chain and a decision variant are created in the package that was asked
  for instead of as local objects; replacing the tree of a hierarchy no longer ends in a
  server error, and numeric node names are stored in their internal form; a conversion the
  server does not keep is no longer reported as set; `bw_get_infosource` reports the real
  object status; a DTP from a DataSource with a 30-character name passes the path check

---

## What's New — v2.0.0 · 21 Tools Instead of 134

The largest release so far, in two directions at once: the model now works with a tool
surface a third the size, and the write paths have been checked operation by operation
against what BW actually accepts — so a change the server reports as saved also activates.

### 🎯 Focused tool surface, now the default

- **21 tools instead of 134.** Each focused tool stands for a group of operations and selects
  one through its `type` or `operation` parameter: `bw_read` reads any object type,
  `bw_write_adso` creates and changes aDSOs, `bw_activate` checks, activates and unlocks.
  Nothing was removed — every operation is still there, with the same parameters and behaviour
- **A third of the context.** The tool definitions take about a third of the space they
  took before, which leaves the model more room for the actual work. In our tool-selection benchmark it
  picked the right operation as often on the focused surface as on the full one
- **`bw_describe` on demand.** The focused tools carry short parameter notes;
  `bw_describe(tool, operation)` returns the complete definition of one operation when the
  model needs it, and a wrong or missing `operation` is refused with the allowed values
  before anything reaches BW
- Roles and platform still apply per operation: a Reader sees only the reading operations,
  and a BW 7.5 system only what it can answer

### Upgrading to 2.0

The one breaking change: **clients now see the focused tool names.**

- **Allowlists and permission settings** that name full tools (`bw_get_adso`,
  `bw_update_transformation`, …) need the focused names (`bw_read`, `bw_write_transformation`, …)
  — or set `BW_TOOL_MODE=full` to keep the full surface exactly as it was
- **Scripts and automations** that call the server directly with full tool names keep working
  without a change: a full tool name sent to the server is answered in either mode
- **Skills and prompts** that name full tools in their text are best moved to the focused
  names — an agent can only pick from the tools it is shown — or run with `BW_TOOL_MODE=full`
- **Hosted on SAP BTP:** role collections and scopes are unchanged
- The mapping from every full tool to its focused tool and operation is in
  [Tool modes](TOOLS.md#tool-modes)

### On every release (BW/4HANA and BW 7.5)

**✅ Check before you activate**

- New `bw_check` (operation `check` of `bw_activate`) — runs the activation checks on the
  saved version of an object, as "Check" in the modeling tools does, without activating
  anything and without a lock. The answer says whether the object would activate and why
  not. It is a read operation, so read-only users can use it too

**🧱 Writes that activate the first time**

- **aDSO** — a type change now writes the type as a whole and drops what the new type cannot
  carry; removing a field removes its key, partition and index entries with it; an
  InfoObject brings its compounding parents along; key fields are checked before they are
  saved, and every one of these is reported in the answer
- **CompositeProvider** — `update_join` gives both sides of a join key the common target
  field BW requires, a compounded field brings its compounding parent, and mapping an input
  again no longer leaves duplicate fields behind
- **InfoObject** — attributes can be key figures, units and time characteristics, display
  attributes can be time-dependent, and a navigation attribute BW would refuse is refused
  before anything is written

**🆕 New capabilities**

- **Open Hub Destinations** can be created from an aDSO or CompositeProvider and changed
  — table and file destinations, write mode, key, fields and file properties
  (`bw_create_open_hub`, `bw_update_open_hub`)
- **Partitions and data tiering of an aDSO** — static range partitions or dynamic
  partitioning (`manage_partitions`), hot and warm storage per object or per partition
- **Master data, text and hierarchy properties of a characteristic** — text lengths,
  language- and time-dependent texts, hierarchies with version and time dependency

### BW/4HANA

**🔀 Transformations and DTPs**

- The rule of a field can be changed from any type to any other — direct, time conversion,
  constant, formula, routine with several source fields, lookup — and a lookup binds every
  key field of the object it reads from
- `bw_update_dtp` takes the execution settings: package size and parallel extraction,
  request selection, error handling, SAP HANA execution and the batch manager. Each value is
  checked against what the server admits for that DTP, so an inadmissible setting is refused
  with the admissible ones instead of an HTTP 500 without a message

**📤 Open Hub from a query**

- A query can be released as an InfoProvider and used as the template and source of an Open
  Hub Destination, so the result of a query lands in a table or file through a DTP

### Also in this release

- Query structures: where a hierarchy holds a text node and a characteristic value of the same
  name, `node_type` says which one a restriction means, and `switch_hierarchy` keeps the kind
  of each node (#52)
- Fixed: `bw_update_infoobject` reported a refused activation as success — the answer now
  carries the server's messages and says that the change is saved but not active; a
  characteristic with a compounded attribute can be changed again; `bw_run_dtp` says when a
  delta found nothing to load instead of reporting a started request; `bw_get_request`
  refuses a malformed request id instead of returning the whole process history; texts with
  `&` or quotes no longer break a save

---

## What's New — v1.10.0 · Repeat a Failed Chain Step

### BW/4HANA

**🔁 Process chains, repaired in place**

- New `bw_restart_process_chain_step` — repeats a failed or canceled step of a chain run, as
  "Repeat" in the process chain monitor does: the step runs again as a new instance of the
  same run and the chain carries on along its success links, instead of restarting the
  whole chain or running the DTP on its own

**💶 Key figures with a variable unit or currency**

- `bw_create_infoobject` and `bw_update_infoobject` take `unit_currency_infoobject`, the unit
  characteristic that supplies the currency or unit per record — an amount carrying several
  currencies can now be created at all

### On every release (BW/4HANA and BW 7.5)

**📐 Query design, continued**

- Structure members can be restricted to characteristic values in a hierarchy, not only to
  text nodes, and `switch_hierarchy` takes key and node type from the new hierarchy (#52)
- `bw_update_query_characteristic` sets a query-specific description for a characteristic

### Also in this release

- Fixed: a transformation with a combined quantity + unit rule can be changed again (#51);
  aggregations BW ignores are refused instead of reported as set; descriptions land in the
  logon language; restricted key figures keep their value on characteristics with a
  conversion routine

---

## What's New — v1.9.1 · Secure Sign-in on SAP BTP

**🔒 Security fix for hosted servers.** On SAP BTP, a client that registered itself could
complete the sign-in of a user who was already logged in through SSO without that user's
approval ([GHSA-6935-r3wv-f646](https://github.com/arc-mcp/arc-1/security/advisories/GHSA-6935-r3wv-f646)).
Every new sign-in now shows an approval page with the client's name and return address.
Local use over stdio is not affected. **If you host the server, update the XSUAA instance
as well as the app** — `xs-security.json` now holds only the server's exact callback; see
[docs/CLOUD-FOUNDRY.md](docs/CLOUD-FOUNDRY.md). Thanks to @marianfoo (#49).

### On every release (BW/4HANA and BW 7.5)

**📐 Query design, continued**

- New `bw_update_query_exceptions` — creates, changes and removes the exceptions that colour
  data cells: thresholds per alert level, fixed or by formula variable, the members they are
  evaluated on and the cells that show the alert; `for_each_member` creates one per key figure
- The characteristic structure of a query can now be created, and holds formulas — a
  comparison of two selections gets its delta and percentage columns in one call

### Also in this release

- `bw_update_composite_provider` switches navigation attributes of a field on or off, and
  names the union parts that cannot deliver them before activation refuses them
- Fixed: saving a characteristic with more than one attribute, source fields of providers
  with field groups, and auto-mapping of reserved fields; dependency advisories cleared

---

## What's New — v1.9.0 · Analysis for Office Workbooks

The workbooks your planners and controllers actually work in are now within reach of the
agent: find them, see what they depend on, take one out of BW, change it, and put it back
into the role menu where users open it.

### On every release (BW/4HANA and BW 7.5)

**📊 Analysis for Office workbooks stored in BW**

- New `bw_list_afo_workbooks` — every workbook stored in BW with its where-used list: data
  sources, planning functions and sequences, BPC models, role menus, last change.
  `used_object` answers the question to ask before touching a query or planning function:
  *which workbooks break if I change this?*
- New `bw_get_afo_workbook` — fetches a workbook exactly as Analysis for Office opens it,
  without taking the edit lock, so nobody working in it is disturbed. BW checks the
  caller's authorization, so under principal propagation everyone gets only what they may open
- New `bw_save_afo_workbook` — saves a workbook back the way Analysis for Office does and
  adds it to a role menu; the where-used list is built from the file itself, so a planning
  function added to the workbook is recorded in BW. Nothing is overwritten without
  `overwrite: true`

Together they close the loop: take a workbook out of BW, change it, and save it back to the
role menu your users open it from.

**🌳 Hierarchy nodes in query structures**

- Structure members can be restricted to hierarchy nodes or a hierarchy node variable, in the
  key figure structure and in the characteristic structure
- `switch_hierarchy` moves every node restriction of a structure to another hierarchy in one
  save, with renamed nodes mapped; unknown hierarchies and nodes are refused before BW stores
  them silently (#50)

### BW/4HANA

**🧮 Agentic Planning, continued**

- New `bw_set_adso_planning_mode` — switches a planning aDSO between planning and loading,
  as the toggle in the BW/4HANA Cockpit does, and checks that the switch took effect
- New `bw_add_process_chain_plswitch` — puts the switch to load mode and back around the
  load of a planning aDSO in a process chain, in one call and without the chain editor
- New `bw_delete_adso_data_selective` — selective deletion by conditions on characteristics;
  simulates first and counts what would go

**🛠️ Fixes and improvements**

- SAP sessions are ended after every tool call instead of piling up in SM04 until users are
  locked out (#48); connections to the backend are reused, so reads answer faster; an
  InfoArea can be moved back to the top level

Thanks to @alxy for #50, and to @army113 and @MWKAnalytics for the analysis behind #48.

---

## What's New — v1.8.0 · Agentic Planning Modelling

An agent can now build a BW planning model end to end — aggregation level, planning
functions, filters and the planning sequence that ties them together — and start the
process chain that runs it.

### BW/4HANA

**🧮 Agentic Planning Modelling**

- New `bw_create_planning_function` / `bw_update_planning_function` — every standard
  function type, each one created and read back: copy, delete, repost, distribution by key
  and by reference data, set values, revaluation, formula (FOX), characteristic
  relationships, currency and unit translation, forecasting
- Characteristic usage, conditions, parameters (constant or variable), key figure and data
  selections in the same call; what the function type may not change is refused before saving
- New `bw_create_planning_filter` / `bw_update_planning_filter` and
  `bw_create_planning_sequence` / `bw_update_planning_sequence`; `bw_delete` removes both
- Deeper reads: `bw_get_planning_filter`, characteristic relationships and data slices in
  `bw_get_planning_properties`, the function type with all its parameters and the block
  characteristics in `bw_get_planning_function`

**💱 Currency translation and unit conversion types**

- New `bw_get_conversion_type` / `bw_create_conversion_type` — currency translation and
  unit conversion types with every option of the BW Modeling Tools: source and target fixed,
  from the record or from a variable; exchange rate type, rate and time reference; unit
  factors from T006, an InfoObject or SI units; `bw_delete` removes them
- Not a planning-only object: a translation type created here serves queries,
  transformation rules and planning functions alike — until now none could be created
  outside the modeling tools

**▶️ Process chains start on request**

- New `bw_start_process_chain` — starts a chain now, in the background; with
  `wait_seconds` it waits for the result, and the log ID leads straight into
  `bw_get_process_chain_run_detail`

**🌳 Hierarchies**

- New `bw_get_hierarchy`, `bw_create_hierarchy`, `bw_update_hierarchy`,
  `bw_delete_hierarchy` — text and value nodes; replacing the tree keeps the hierarchy ID,
  so queries that use it keep working

**🔁 Transformations on a transport**

- `bw_create_transformation` takes a transport request and can activate in the same call (#32)

### On every release (BW/4HANA and BW 7.5)

**📈 Query statistics without SAP GUI**

- New `bw_query_statistics` — executions, users, runtime percentiles and the slowest runs
  broken down by layer, read from the BW statistics; `bw_query_data` with
  `with_statistics` measures its own call (#44)

**🔤 Formula and text variables**

- `bw_create_variable` creates formula variables (dimension, default value, unit or
  currency) and text variables (replacement path or exit); text variables in descriptions
  are bound so they resolve at runtime instead of showing `&NAME&` (#47)

**🔍 Query data that says what happened**

- `bw_query_data` filters hierarchy nodes, keeps interval bounds, says whether more rows
  follow and lists what BW did not apply (#45); `bw_get_query` shows display hierarchies

**🛠️ Fixes**

- A short dump no longer leaves the server unable to lock; amount key figures activate;
  creates work behind a BTP destination and release their lock when they fail; master
  system read from the system (#34); rate limit per client on Cloud Foundry (#35);
  dependency advisories cleared (#40)

Thanks to @MWKAnalytics and @oliverluette for the analyses behind #44, #45 and #47.

---

## What's New — v1.7.0

### On every release (BW/4HANA and BW 7.5)

**📊 Queries, finished in the tools**

- New `bw_update_query_cells` — reference, formula and help cells in two-structure queries
- Scaling and local calculation on structure members, exception aggregation on reusable CKFs
- `bw_get_query` shows cells, selections, calculation and exception aggregation as written
- `bw_get_query` shows the key date and, for every variable, where the query uses it, so a
  variable behind the key date no longer looks unused

**🧩 CompositeProviders ready for queries**

- Field groups and name usage (`direct` / `unique_name`) via `bw_update_composite_provider`
- Fields named after their InfoObject use it directly, so a query finds them by that name

**🧭 Data flow with direction**

- `bw_xref` says which way every transformation and DTP points (upstream / downstream)
- Aggregation levels and planning functions appear in the where-used list with direction,
  so the planning input of a provider is visible in its lineage

**🛡️ No silent no-ops**

- A writing tool refuses a parameter it does not declare instead of reporting success
- `bw_get_transformation` and the classic metadata reader show the aggregation type per rule

**☁️ Hosted on SAP BTP**

- The login no longer asks for the `read` scope alone, so a caller with the developer role
  gets the write tools in every MCP client, and an analyst-only role is accepted

### BW/4HANA specific

**🔁 Transformation rules**

- Aggregation type per rule into a target key figure (`SUM`, `MOV`, `MIN`, `MAX`, `NOP`)
  via `bw_update_transformation` — a key figure left on `MOV` in an aggregating
  transformation no longer has to be fixed by hand
- Currency and unit conversion on direct rules; rules on currency or unit key figures
  now activate

### BW 7.5 specific

**🏛️ Lineage where no REST route exists**

- `bw_xref` lists the analysis processes that write to or read from a provider
- `bw_read_metadata_tables` reads InfoPackages (selections, routines, file settings, load
  history), the field rules of analysis processes and the global part of transformation routines
- Classic DSOs, InfoCubes and MultiProviders list their fields with meaning; MultiProvider
  parts come with their type
- The DTP filter is readable through an optional helper endpoint in `bw75/`
- Metadata reads on a BTP-hosted instance no longer fail with HTTP 500 at the start of a call

**On BW/4HANA nothing breaks** — what a classic release needs is added beside the existing
behaviour, never in place of it.

---

## What's New — v1.6.0

Modelling on a classic **SAP BW 7.5 on HANA** system is verified in both directions — every
create and update tool was run against a 7.5 backend and read back — and the last of the
reusable query building blocks, the variable, can now be read back and corrected too.

**🏛️ Writing on BW 7.5 on HANA**

- InfoAreas, InfoObjects, aDSOs, InfoSources, CompositeProviders, queries with their
  reusable components, aggregation levels, activation, move, unlock and delete — each
  written and read back on a 7.5 system
- `bw_system_profile` names the status of every write tool on the connected system, so
  "can I model this here" is answered by the server

**🔤 Variables, read back and corrected**

- `bw_get_variable` returns what was actually stored. The modelling API accepts an enum
  literal it does not know, saves its default and still reports the object as consistent,
  so a create alone proves nothing
- `bw_update_variable` corrects one with its UID unchanged, so references from queries,
  CKFs and structures survive — the only path before was delete-and-recreate, which BW
  refuses once anything references the variable

**On BW/4HANA nothing changes** — what a classic release needs is added beside the existing
behaviour, never in place of it.

---

## What's New — v1.5.0

Classic SAP BW 7.5 becomes a first-class system, business users get a client of their own,
and the reusable query building blocks — calculated key figures, restricted key figures and
structures — can now be created and changed rather than only read.

**🏛️ Classic BW 7.5, properly supported**

- `tools/list` follows the platform: a tool whose resource a 7.5 does not publish is no longer offered there, and each one names the call that answers the same question instead. The platform is detected from the system's own `bw.b4hanamode` flag and its discovery document, so the system decides and not a hardcoded release list. On BW/4HANA nothing changes
- `bw_read_metadata_tables` gains the object types those hidden tools would have answered for: planning functions, sequences, characteristic relationships and data slices (`PLSE`, `PLSQ`, `PLCR`, `PLDS`), process chain runs with their steps and the process variant behind each (`RSPCLOG`), and the load history of an aDSO (`ADSO`)
- It also reads the **Analysis Process Designer** (APD, `object_type="ANPR"`) — nodes in execution order with the object each source reads and each target writes, the edges between them, filters, formulas and the ABAP of a routine node. No release ever published a REST resource for it, and BW/4HANA dropped the object type, so this is the only route to one

**👤 A client for business users**

- The new **BW MCP Analyst** role collection offers 14 tools instead of 107: run a query — or a provider directly — read the characteristic values to filter by, find what there is to ask, and understand what the numbers mean. The size is the point: a client carrying every tool reaches for the wrong one far more often
- Purely additive. `read` is unchanged and still admits everything it did, `analyst` is a strict subset of it, and a caller may hold both

**🧱 Reusable query building blocks**

- `bw_create_ckf` / `bw_update_ckf` — calculated key figures, with the formula as an operator/operand tree that `bw_get_ckf` hands back unchanged. `update` takes targeted operations, so another summand can be added to a sum without rebuilding the expression
- `bw_create_structure` / `bw_update_structure` — reusable key figure structures. A change reaches every query that embeds the structure, which is why it happens at the structure rather than through one query that uses it
- `bw_update_rkf` — a restricted key figure keeps its UID when changed, so references from CKFs, structures and queries survive. Until now the only correction was delete-and-recreate, which is impossible once the RKF is referenced anywhere

**🔑 Client compatibility (hosted instance)**

- The OAuth metadata advertises `scopes_supported`. Without it a client requests no scopes at all, and Copilot's older auth code then fails with `scope.split is not a function` (fixed upstream in vscode#325344, but the Eclipse Language Server lags behind)

**✨ Also new**

- `bw_delete_request` deletes load requests — with the data they brought in and their entry in request management
- Characteristics can be modelled for values with lower case letters or umlauts (`lower_case`), which previously failed at request activation rather than at load time
- `bw_get_request` reads the log of each process step, so a failed activation names the value and the characteristic that caused it

---

## What's New — v1.4.1

A maintenance release: the two connectivity fixes that BTP deployments have been running behind a Cloud Connector, instance identity in the handshake, and a set of end-routine defects.

**🔌 Connectivity**

- `rawPost` / `rawPut` / `rawDelete` go through the shared client, so they keep the Cloud Connector proxy and its authorization header. Behind a BTP connectivity proxy they used to resolve the virtual destination host themselves and fail with `ENOTFOUND`, taking ADT DataPreview and every transformation write with them ([#24](https://github.com/dnic-dev/bw-modeling-mcp/issues/24))
- `bw_push_data` and `bw_get_push_schema` use that same client and therefore honour the BTP destination and principal propagation ([#25](https://github.com/dnic-dev/bw-modeling-mcp/issues/25))

**🏷️ Instance identity**

- `BW_MCP_SERVER_NAME` names the instance in the handshake, and `BW_MCP_SYSTEM_LABEL` puts the connected system on the first line of the instructions the server now sends — so several instances stay apart in clients that only show an opaque connector id. `serverInfo.version` follows `package.json` again. Both variables are optional; without them the handshake is unchanged ([#26](https://github.com/dnic-dev/bw-modeling-mcp/issues/26))

**🔁 End routines**

- Adding a routine no longer leaves its generated class inactive, the generated AMDP skeleton names plain fields correctly on field-based providers, and `bw_set_transformation_routine_fields` reads the transformation back instead of reporting a field list it never stored ([#21](https://github.com/dnic-dev/bw-modeling-mcp/issues/21))

---

## What's New — v1.4.0

**🎯 SAP BW 7.5 on HANA**

Until now almost every call against a BW 7.5 system failed with HTTP 406, because the 7.5 REST framework looks the `Accept` header up case-sensitively. A small ABAP **post-exit** neutralises that — an enhancement, no modification. With it in place **every REST endpoint that exists on 7.5 is reachable**.

- **📘 [bw75/BW75-SUPPORT.md](bw75/BW75-SUPPORT.md)** — root cause, the ABAP code, the SE24 setup steps, and what BW 7.5 ships no REST resource for — split into what is reachable another way and what is not
- **`bw_system_profile`** — one call and the agent knows what it is working on: BW/4HANA or classic BW, which REST endpoint groups the system publishes, and whether the three preconditions hold (`Accept`-header handling, ADT DataPreview access, query reporting). It can then take the route that works on this release — reading a transformation from the metadata tables where there is no REST resource for one — instead of discovering the release through failed calls
- **`bw_read_metadata_tables`** — reads straight from the metadata tables what the system publishes no REST resource for:
  - **Transformations** — field mappings with their rule types, and the source of the start, end, expert and field routines
  - **DTPs** — path, resolved transformation, extraction mode and error handling
  - **Classic providers** — `ODSO`, `CUBE` and `MPRO`
  - **Process chains** — steps with their variant parameters and the dependencies between them, in the order the chain runs
  - **Load history** of an InfoCube or DataStore object — request, status, update mode, start, user, duration, records and source

**🔗 Process chains, edited in place**

- **`bw_add_process_chain_edge`**, **`bw_remove_process_chain_edge`**, **`bw_remove_process_chain_step`** — change one dependency or one step instead of rewriting the whole model. Removing a step takes its edges and its inline variant with it and bridges the gap, so the strand stays connected
- Steps are addressed by name — a DTP, an aDSO, the program of an ABAP step, a collector type, or `#<index>`. An ambiguous name is rejected with the candidates listed rather than resolved by guesswork
- `before` / `after` now inserts a DTP or ABAP block **in series**: the target's edges are rerouted through the block, so it really runs ahead of or behind that step

**🧱 Remodeling monitor**

- **`bw_list_remodeling_requests`**, **`bw_get_remodeling_request`**, **`bw_run_remodeling`** — monitor, diagnose and run remodeling requests: the five processing steps with their status and the application log per step, plus execute, restart, reset and reset-step. Running a rule restructures the InfoProvider and converts its data, so this is a write with data impact

**📐 Query characteristic properties**

- **`bw_update_query_characteristic`** — display of result rows, display as key/text, access type for result values, sorting, cumulation, display level, and the hierarchy assignment with its display options. `"*"` applies one set of properties to every characteristic in the layout

**🗂️ aDSO field groups**

- **`bw_update_adso`** takes a `dimension` on `add_field` and `add_pure_field`, so a new field is created in the right group — a key figure lands in the key figure group instead of the catch-all. That is where the value is: the second activation, and with it the reactivation of every aggregation level, transformation and DTP behind the aDSO, does not happen at all
- `update_field_properties` takes the same parameter to move an existing field between groups, and changes nothing else about it
- Group names are defined per aDSO rather than by a fixed vocabulary, so an unknown name is refused with the declared groups listed instead of quietly falling back to the catch-all

**🔧 Minor changes and fixes**

- DTP filters take the full range vocabulary — sign `I`/`E` with `Equal`, `Between`, `ContainsPattern` and the comparison operators — validated against the operators the field itself publishes
- The CSRF token fetch is retried once on a dead keep-alive socket, which used to abort a run of process-chain writes mid-sequence
- Process-chain run timestamps are parsed again ([#15](https://github.com/dnic-dev/bw-modeling-mcp/issues/15))
- `bw_get_request` works for requests without a process log ([#16](https://github.com/dnic-dev/bw-modeling-mcp/issues/16))
- A failed transformation model serialization is reported as such instead of dumped ([#17](https://github.com/dnic-dev/bw-modeling-mcp/issues/17))
- `NODESNOTCONNECTED` is no longer reported as an InfoArea ([#18](https://github.com/dnic-dev/bw-modeling-mcp/issues/18))
- Namespaced object names such as `/NAMESPACE/OBJECT_NAME` are addressed correctly in every URL ([#19](https://github.com/dnic-dev/bw-modeling-mcp/issues/19))

---

## What's New — v1.3.0

**🚀 CompositeProvider authoring**

- **`bw_create_composite_provider`** — a Union or Join node with its source providers attached, or a copy of an existing CompositeProvider
- **`bw_update_composite_provider`** grew from two actions to eight: `add_input`, `remove_input`, `update_mapping`, `update_join`, `remove_join` and `update_settings` alongside the existing `add_field` / `remove_field`
- Field mappings are resolved from each source's own metadata, so field-based and InfoObject-based providers both work as sources
- Join conditions are set per input pair — which is how BW models an N-way join: one condition per pair

Verified against a BW/4HANA system all the way to an **activated** CompositeProvider. That distinction matters here: the backend accepts a model it will later refuse to activate, so a successful save proves nothing.

This began as a contribution — the traced payloads come from [#20](https://github.com/dnic-dev/bw-modeling-mcp/pull/20) by [@JosephManu12](https://github.com/JosephManu12), ported onto the current code base and extended.

**📊 Aggregation levels**

- **`bw_create_aggregation_level`** and **`bw_update_aggregation_level`** — built on an aDSO or on a CompositeProvider, over all fields of the provider or a chosen subset
- Reading planning objects was already possible; the aggregation level is the first one the server can create

**🎛️ Query variables**

- **`bw_create_variable`** covers all four processing types — user entry, **customer exit**, authorization and replacement path — for characteristic values, hierarchies and hierarchy nodes, with the usual selection and entry-requirement options

**🔧 Minor changes and fixes**

- Locks are released by the session that holds them — previously `?action=unlock` from another session answered HTTP 200 without releasing anything, leaving objects locked until the session timed out or SM12 was used ([#13](https://github.com/dnic-dev/bw-modeling-mcp/issues/13))
- `bw_unlock` accepts `hcpr` and `alvl`
- `adtcore:masterSystem` comes from the system's logical system name instead of the URL host, which produced `LOCALHOST` behind a destination ([#13](https://github.com/dnic-dev/bw-modeling-mcp/issues/13))
- The CompositeProvider read uses a fresh session, so it no longer serves a stale model buffer right after a write
- Labels are XML-escaped on write and decoded on read — an `&` used to fail the request with HTTP 500
- Key figures are detected in Union nodes, which carry no dimension to read them from

---

## What's New — v1.2.0

**Central hosting on SAP BTP Cloud Foundry with XSUAA OAuth and role-based access control. Game-changer for enterprise deployments.**

> **Backwards compatible — local use is unchanged.** Existing stdio setups (`npm start`, Claude Desktop, etc.) keep working exactly as before: no auth, no BTP, no config changes. Upgrading to v1.2.0 is non-breaking — central hosting is purely additive.

**🚀 The Big Picture**

- **BTP Cloud Foundry HTTP Server** — the MCP can now run as a central service on enterprise infrastructure (not just locally). `npm run start:http` launches an Express server bound to XSUAA, destination, and connectivity services
- **XSUAA OAuth Authentication** — **same [@arc-mcp/xsuaa-auth](https://github.com/arc-mcp/xsuaa-auth) module as [ARC-1](https://github.com/arc-mcp/arc-1)** for ecosystem consistency. Stateless Dynamic Client Registration (DCR) + callback proxy. Users log in via BTP identity, the server respects their identity for analytics and auditing (principal propagation ready)
- **Role-Based Access Control (RBAC)** — `xs-security.json` defines two scopes and **suggested default role collections** that can be customized to your needs:
  - **`BW MCP Reader`** — read-only metadata and query tools (`read` scope). Ideal for analysts and report consumers
  - **`BW MCP Developer`** — full access: create/update/delete/activate/push (`write` scope, implies `read`). For modelers and data engineers
  - Scope enforcement in `src/scopes.ts` is explicit on reads (safe by default), automatic on writes (new write tools require admin to whitelist for read-only)
  - **Customize for your org:** Extend with `query`, `monitor`, `metadata`, `data_push`, `admin` scopes for finer granularity
- **Cloud Connector Integration** — on-premise BW systems route through BTP destinations + Cloud Connector

**📋 What This Enables**

| Scenario | Before | Now |
|----------|--------|-----|
| **One analyst, one BW system** | stdio on analyst's machine | BTP server, analyst logs in with their own identity |
| **Many analysts, shared server** | impossible (no central auth) | all log in via BTP, each user's identity flows to BW |
| **MCP tool permissions** | none — whoever runs it can call every tool | grant tools per role, **independent of BW authorizations**: e.g. a BW developer restricted to read-only in the MCP, or the querying tools withheld from someone who may otherwise view data |
| **BW authorizations** | always enforced via the user's own credentials | unchanged — still fully enforced; principal propagation means each caller acts as themselves, never a shared identity |
| **Enterprise audit trail** | limited | XSUAA logs all logins; with principal propagation BW session logs show the true user |

**⚙️ Configuration**

- `manifest.yml` — Cloud Foundry app manifest (512 MB, 1 GB disk, BW destination + client + language)
- `xs-security.json` — XSUAA config; extend with `query`, `monitor`, `metadata`, `data_push`, `admin` scopes if finer granularity is needed
- Transport: stdio via `node dist/stdio.js` (default), HTTP+OAuth via `npm run start:http` (= `node dist/http.js`, as used by `manifest.yml`)

**📖 Documentation**

See [docs/CLOUD-FOUNDRY.md](docs/CLOUD-FOUNDRY.md) for the full setup: services, destinations, XSUAA, Cloud Connector, and principal propagation (Stage 2).

**🔐 Security Notes**

- Write scope implicitly grants read (one-way: read tools do not grant write)
- New write tools default to requiring `write`; old read tools explicitly whitelist for `read`
- Principal propagation requires CERTRULE + ICM trust on BW side (see docs/CLOUD-FOUNDRY.md §3)
- stdio mode is unchanged and auth-free

---

## What's New — v1.1.0

**Two new authoring tools and a safer DTP filter-routine path.**

**🏆 New tools**

- `bw_create_rkf` — create a reusable Restricted Key Figure (ELEM) on an InfoProvider from a base key figure plus characteristic restrictions. Built for mass creation (one RKF per call); each value is validated against the InfoProvider and written consistent, no separate activation
- `bw_add_process_chain_program` — add an "Execute ABAP Program" step (RSPC type ABAP) to an existing chain, optionally with an SE38 variant; in-place edit with `before` / `after` / `predecessor` positioning, idempotent

**➕ Improved**

- `ADSOREM` step type (DSO request cleanup) in `bw_create_process_chain` and `bw_update_process_chain` — per-aDSO cleanup action and request selection

**🐛 Fixes**

- `bw_set_dtp_filter_routine` — the routine is syntax-checked before activation; broken code is reported instead of falsely marked "activated", the ADT lock is released on error, and real activation failures are surfaced
- Process chain transport check — a stale-session `validateobject` 404 is handled softly instead of aborting, so it no longer blocks follow-up writes to local (`$TMP`) chains

---

## What's New — v1.0.0

**The biggest feature drop yet — and the jump to 1.0.** A broad wave of write tools rounds out full **read/write BW/4HANA modeling coverage**.

**🏆 Query authoring — from read-only to fully writable**

- `bw_create_query` — create a new query (ELEM) on an InfoProvider; with `copy_from`, clone an existing query in full (layout, filter, variables, key figures)
- `bw_update_query_layout` / `bw_update_query_filter` / `bw_update_query_key_figures` / `bw_update_query_settings` — edit rows/columns/structures/free characteristics, restrictions, key figures (RKF/CKF references plus local formula members over the full BW operator catalog with operand-count validation), and query properties; all accept an optional `transport` request
- query deletion via `bw_delete`

**🏆 Process chain authoring, extended**

- `bw_append_process_chain_dtp` — append a DTP load step (optionally with its own DSO activation) to an existing chain
- `bw_swap_process_chain_dtp` — swap one DTP load variant for another
- `bw_add_process_chain_error_links` — add on-error (negative) links, mirroring the existing success links
- `bw_create_decision_variant` — create a DECISION process variant for branch/decision steps

**➕ More new tools & improvements**

- Transport lifecycle: `bw_create_transport_task` (add a user task to a workbench transport), `bw_list_changeable_transports` (list requests and their tasks)
- DataSource authoring: `bw_change_datasource_delta` (delta process), `bw_set_datasource_fields` (transfer flags + segment language field)
- `bw_set_transformation_expert_routine` — write Start/End/Expert routine code transport-stably into the transformation master
- `bw_create_dtp` — `target_object_subtype` (ATTR / TEXT / HIER) reaches InfoObject text and hierarchy targets, not just attributes

**🐛 Stability fixes**

- Fresh-session hardening across all object types: transformation runtime switches are no longer falsely reported as unpersisted or silently reverted, and stale inactive-shadow reads (notably on `bw_get_dtp`) are gone

---

## What's New — v0.9.0

**Integrated Planning — complete read-only coverage**

All four core object types of BW Integrated Planning (IP / embedded BPC) are now readable:

- `bw_get_aggregation_level` — reads an Aggregation Level (ALVL): the planning-enabled view on top of an InfoProvider, with the complete element list — characteristics including compounding, key figures including aggregation behavior, semantics, and unit/currency reference
- `bw_get_planning_function` — reads a Planning Function (PLSE): function type, aggregation level, characteristic usage roles, and the full parameter tree; for FORMULA functions the FOX code is surfaced directly as a parameter value
- `bw_get_planning_sequence` — reads a Planning Sequence (PLSQ): ordered step list with aggregation level, planning function, and filter name per step
- `bw_get_planning_properties` — reads the Planning Properties (PLCR) of a plan-enabled InfoProvider: key-date mode, maximum characteristic combinations, and save strategy

**Process chain authoring and monitoring**

Building on the existing `bw_get_process_chain` (structural read), three authoring and three monitoring tools are now available:

- `bw_create_process_chain` / `bw_update_process_chain` / `bw_activate_process_chain` — create, replace the step model of, and activate a Process Chain (RSPC); supported step types: `DTP_LOAD`, `ADSOACT`, `CHAIN` (local sub-chain start, verified), and collectors `AND` / `OR` / `XOR`; inline-configured process types (ABAP programs, OS commands, attribute change runs, etc.) are not yet supported
- `bw_list_process_chain_runs` — execution history of one or all chains: status, timestamps, duration, and log ID
- `bw_get_process_chain_run_detail` — step-level and message-level detail of a single run, including error messages
- `bw_list_process_chain_last_status` — last execution status and scheduling state for every chain in the system

**Further new tools**

- `bw_get_open_hub` — reads an Open Hub Destination (DEST): destination type, source object, DB table, InfoArea, and the complete output field list with types, InfoObject binding, conversion routine, and key flag
- `bw_list_remote_entities` / `bw_create_datasource` — discover HANA views and virtual tables exposed by a source system, then create a DataSource from the server's field proposal; activation is a separate step via `bw_activate`
- `bw_set_transformation_routine_fields` — sets the target fields an END routine writes; accepts an explicit field list or an exclusion list

**Improvements**

`bw_activate` now supports `hcpr` (CompositeProvider); `bw_create_dtp` accepts InfoObject attribute targets (`IOBJ`, mapped to `IOBJA`); `bw_update_transformation` supports field-based direct mappings for targets without an underlying InfoObject.

---

## What's New — v0.8.0

**Runtime tools & request monitoring** — the first tools driven by the BW/4HANA `/sap/bc/.../bw4` manage API (the same operations you'd otherwise perform in the BW/4HANA Cockpit), not the `/sap/bw/modeling` tool API:

- `bw_run_dtp` — start (execute) a DTP load; returns the run request id (RSPM TSN) usable directly with `bw_get_request`
- `bw_list_requests` / `bw_get_request` — monitor load requests: status, records, DTP info, process steps, message log
- `bw_activate_request` — activate loaded data (move a finished load from the inbound table into the active data table + change log)

**BW Bridge connectivity** — authenticate against BW systems running on the SAP BTP ABAP stack (BW Bridge) via a browser-exported cookie file (`BW_COOKIE_FILE`), in addition to Basic Auth; login/session approach analogous to [vibing-steampunk](https://github.com/oisee/vibing-steampunk).

**DataSource (RSDS) across the modeling lifecycle** — create an aDSO from a DataSource template (`bw_create_adso`), use a DataSource as DTP source (`bw_create_dtp`), and activate a DataSource (`bw_activate`).

**Fixes** — query reads negotiate the backend content-type version via discovery (fixes HTTP 415 on higher SP levels, #11); DTP activation no longer reports a false "transformation inactive"; field-add works on staging/inbound aDSOs without key elements; DATS date constants survive activation; transformation rule editing picks the correct rule when a start/end routine exists.

---

## What's New — v0.7.0

Process Chain support and DataSource data preview:

- `bw_get_process_chain` — reads a complete Process Chain definition including all steps, conditional dependencies, DECISION branch labels, and inline variant configuration; automatically fetches and embeds variant detail (ABAP program + selection variant, TRIGGER scheduling, ADSOACT target aDSO, ADSOREM cleanup settings, PLSWITCHL/P target, DECISION branching formulas) for each step in a single call — deterministic, no additional prompting needed; supports recursive sub-chain expansion by calling the tool again on any referenced chain name
- `bw_get_process_variant` — reads the configuration detail of any individual process step variant; generic across all 93 BW/4HANA process types; oDetail returned as structured JSON
- `bw_preview_datasource` — fetches a live data preview from any DataSource; resolves field names automatically from the DataSource structure and renders a formatted table; record count configurable (default 20)

---

## What's New — v0.6.0

BW Role Management — four new tools for reading and managing query-to-role assignments: `bw_get_roles` (full role hierarchy), `bw_get_role_queries` (all published queries per role), `bw_get_query_roles` (which roles a query is published in), `bw_set_query_roles` (publish or remove a query from a role or folder, including support for nested menu folders).

---

## What's New — v0.5.0

Live data querying:

- `bw_query_data` — executes a BEx Query or previews data from any InfoProvider (aDSO, CompositeProvider) via the BICS reporting endpoint; supports variable input, axis layout control (ROWS/COLUMNS/FREE), characteristic filters with include/exclude and range operators, hierarchy drill-down (expand/collapse nodes), pagination, and structure member selection; renders a formatted table with hierarchy indentation
- `bw_get_filter_values` — looks up valid characteristic values before setting filters or variables; supports wildcard search and optional InfoProvider scoping
- `bw_get_query` — now returns a compact human-readable summary by default; use `format="raw"` to get the previous full JSON output

---

## What's New — v0.4.0

DataSource and source system navigation:

- `bw_get_dataflow` — traces the complete structural data flow graph of any BW object in any direction (upwards / downwards / both); mirrors the Eclipse BWMT Transient Data Flow view
- `bw_list_source_systems` — lists all logical source systems (LSYS) registered in BW, filterable by type (ODP_SAP, ODP_CDS, ODP_BW, ODP, FILE, HANA_SDA, HANA_LOCAL)
- `bw_list_datasources` — recursively lists all DataSources under a source system with full APCO hierarchy path
- `bw_get_source_system` — reads full source system metadata: type, description, connection details (ODP context/destination, HANA remote source, schema)
- `bw_get_datasource` — reads complete DataSource structure: all fields with types, lengths, transfer flags, key flags, conversion exits, unit/currency references, and adapter configuration
- `bw_xref` — new `source_system` parameter for `object_type=RSDS`; the correct space-padded objectName is built automatically

---

## What's New — v0.3.0

CompositeProvider read support and BW repository navigation:

- `bw_get_composite_provider` — reads a CompositeProvider structure: view node type (Union/Join), source providers with mapping counts, all fields with dimension classification, join conditions, and temporal join details
- `bw_get_ckf` — reads a global Calculated Key Figure with recursively resolved human-readable formula and full dependency graph of referenced sub-components
- `bw_get_rkf` — reads a global Restricted Key Figure: base measure and all characteristic restriction groups
- `bw_get_structure` — reads a global Structure: all members with Formula/Selection breakdown, characteristic filters, and optional child members
- `bw_list_contents` — navigates the full BW repository tree (InfoAreas → type folders → objects → sub-folders), mirroring the Eclipse BWMT Project Explorer
