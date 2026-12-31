# Tools Reference

Every tool the server exposes — 190 in total — with what it does and the parameters that matter.
Tools marked _(Read only)_ change nothing in BW; everything else writes, activates, runs, or unlocks.
A writing tool refuses a parameter it does not declare and names the ones it takes, so a misspelt
parameter cannot be reported as applied.

For what the server can do as a whole, see [What it can do](README.md#what-it-can-do) in the README.
For the architecture and the full endpoint list, see [ARCHITECTURE.md](ARCHITECTURE.md).

---

## Tool modes

The server offers 23 tools by default, about a third of the tool payload of the full set in the
model's context; `BW_TOOL_MODE=full` offers every operation as a tool of its own instead, as documented
in the reference below. Every operation stays reachable in the default mode: a focused tool stands for
a group of full tools and selects one of them through its `type` (reads) or `operation` (everything
else) parameter, then hands the call to that tool's handler unchanged — same parameters, same enums,
same behaviour. The parameters of a focused tool are the union of its members' parameters, each marked with
the operations that use it; `bw_read` takes one `name` in place of the members' own name parameters.
Large nested item schemas (query operations, process chain steps) keep their type and first sentence,
and `bw_describe(tool, operation)` returns the complete definition of one operation. A wrong or missing
`operation` is refused with the allowed values before anything reaches BW, and so is a missing required
parameter. The scope and platform filters apply to the members, so an operation the caller may not
invoke or the system cannot answer is not listed, and the routes the server's instructions give on a classic
release name the focused calls. A full tool name remains callable in focused mode, so a client holding the
full list keeps working.

| Focused tool | Selector | Operations (full tool in brackets) |
|---|---|---|
| `bw_read` | `type` | `adso` (get_adso), `iobj` (get_infoobject), `area` (get_infoarea), `trcs` (get_infosource), `trfn` (get_transformation), `dtpa` (get_dtp), `query` (get_query), `hcpr` (get_composite_provider), `ckf` (get_ckf), `rkf` (get_rkf), `structure` (get_structure), `key_figure_folders` (get_key_figure_folders), `variable` (get_variable), `rsds` (get_datasource), `lsys` (get_source_system), `dest` (get_open_hub), `rspc` (get_process_chain), `process_variant` (get_process_variant), `program_variant` (get_program_variant), `alvl` (get_aggregation_level), `plse` (get_planning_function), `plsq` (get_planning_sequence), `planning_filter` (get_planning_filter), `planning_properties` (get_planning_properties), `conversion_type` (get_conversion_type), `hierarchy` (get_hierarchy), `push_schema` (get_push_schema), `afo_workbook` (get_afo_workbook), `query_roles` (get_query_roles), `query_check` (check_query_component), `bpf_template` (get_bpf_template), `bpf_instance` (get_bpf_instance) |
| `bw_find` | `operation` | `search` (search), `xref` (xref), `contents` (list_contents), `dataflow` (get_dataflow), `dtps` (get_dtps), `source_systems` (list_source_systems), `datasources` (list_datasources), `remote_entities` (list_remote_entities), `afo_workbooks` (list_afo_workbooks), `roles` (get_roles), `role_queries` (get_role_queries), `metadata_tables` (read_metadata_tables), `system_profile` (system_profile), `bpf_templates` (list_bpf_templates), `bpf_template_versions` (list_bpf_template_versions), `bpf_report_variables` (get_bpf_report_variables), `bpf_web_applications` (list_bpf_web_applications) |
| `bw_monitor` | `operation` | `requests` (list_requests), `request` (get_request), `chain_runs` (list_process_chain_runs), `chain_run_detail` (get_process_chain_run_detail), `chain_last_status` (list_process_chain_last_status), `remodeling_requests` (list_remodeling_requests), `remodeling_request` (get_remodeling_request), `query_statistics` (query_statistics), `bpf_monitor` (get_bpf_monitor), `bpf_instances` (list_bpf_instances), `bpf_todo` (list_bpf_todo), `bpf_reopen_activities` (list_bpf_reopen_activities) |
| `bw_query_data` | `operation` | `run` (query_data) |
| `bw_data` | `operation` | `filter_values` (get_filter_values), `preview_datasource` (preview_datasource), `push` (push_data), `delete_all` (delete_adso_data_all), `delete_selective` (delete_adso_data_selective), `save_afo_workbook` (save_afo_workbook) |
| `bw_activate` | `operation` | `activate` (activate), `check` (check), `unlock` (unlock), `activate_process_chain` (activate_process_chain), `generate_query` (generate_query) |
| `bw_delete` | `operation` | `delete` (delete) |
| `bw_run` | `operation` | `dtp` (run_dtp), `process_chain` (start_process_chain), `restart_chain_step` (restart_process_chain_step), `activate_request` (activate_request), `delete_request` (delete_request), `remodeling` (run_remodeling) |
| `bw_write_adso` | `operation` | `create` (create_adso), `update` (update_adso), `set_planning_mode` (set_adso_planning_mode) |
| `bw_write_infoobject` | `operation` | `create` (create_infoobject), `update` (update_infoobject), `create_hierarchy` (create_hierarchy), `update_hierarchy` (update_hierarchy), `delete_hierarchy` (delete_hierarchy) |
| `bw_write_infosource` | `operation` | `create` (create_infosource), `update` (update_infosource) |
| `bw_write_composite_provider` | `operation` | `create` (create_composite_provider), `update` (update_composite_provider) |
| `bw_write_transformation` | `operation` | `create` (create_transformation), `update_rule` (update_transformation), `set_routine` (set_transformation_routine), `set_expert_routine` (set_transformation_expert_routine), `set_routine_fields` (set_transformation_routine_fields), `delete_routine` (delete_transformation_routine), `set_runtime` (set_transformation_runtime), `update_settings` (update_transformation_settings), `rule_group` (update_transformation_rule_group) |
| `bw_write_dtp` | `operation` | `create` (create_dtp), `update` (update_dtp), `set_filter_routine` (set_dtp_filter_routine) |
| `bw_write_datasource` | `operation` | `create` (create_datasource), `replicate` (replicate_datasource), `set_fields` (set_datasource_fields), `change_delta` (change_datasource_delta) |
| `bw_write_open_hub` | `operation` | `create` (create_open_hub), `update` (update_open_hub) |
| `bw_write_query` | `operation` | `create` (create_query), `update_layout` (update_query_layout), `update_filter` (update_query_filter), `update_key_figures` (update_query_key_figures), `update_characteristic` (update_query_characteristic), `update_cells` (update_query_cells), `update_exceptions` (update_query_exceptions), `update_conditions` (update_query_conditions), `update_settings` (update_query_settings), `create_rkf` (create_rkf), `update_rkf` (update_rkf), `create_ckf` (create_ckf), `update_ckf` (update_ckf), `update_key_figure_folders` (update_key_figure_folders), `create_structure` (create_structure), `update_structure` (update_structure), `create_variable` (create_variable), `update_variable` (update_variable), `copy_component` (copy_query_component), `set_roles` (set_query_roles) |
| `bw_write_planning` | `operation` | `create_aggregation_level` (create_aggregation_level), `update_aggregation_level` (update_aggregation_level), `create_function` (create_planning_function), `update_function` (update_planning_function), `create_sequence` (create_planning_sequence), `update_sequence` (update_planning_sequence), `create_filter` (create_planning_filter), `update_filter` (update_planning_filter), `create_conversion_type` (create_conversion_type) |
| `bw_write_process_chain` | `operation` | `create` (create_process_chain), `update` (update_process_chain), `append_dtp` (append_process_chain_dtp), `swap_dtp` (swap_process_chain_dtp), `add_program` (add_process_chain_program), `add_decision` (add_process_chain_decision), `add_plswitch` (add_process_chain_plswitch), `add_edge` (add_process_chain_edge), `remove_edge` (remove_process_chain_edge), `remove_step` (remove_process_chain_step), `add_error_links` (add_process_chain_error_links), `create_decision_variant` (create_decision_variant) |
| `bw_write_bpf` | `operation` | `create_template` (create_bpf_template), `copy_template` (copy_bpf_template), `new_version` (new_bpf_template_version), `edit` (edit_bpf_template), `update_template` (update_bpf_template), `validate` (validate_bpf_template), `activate` (activate_bpf_template), `unlock` (unlock_bpf_template), `delete_draft` (delete_bpf_template_draft), `add_to_transport` (add_bpf_template_to_transport), `add_activity` (add_bpf_activity), `update_activity` (update_bpf_activity), `remove_activity` (remove_bpf_activity), `move_activity` (move_bpf_activity), `add_action` (add_bpf_action), `update_action` (update_bpf_action), `remove_action` (remove_bpf_action), `move_action` (move_bpf_action) |
| `bw_run_bpf` | `operation` | `create_instance` (create_bpf_instance), `start_instance` (start_bpf_instance), `suspend_instance` (suspend_bpf_instance), `resume_instance` (resume_bpf_instance), `reset_instance` (reset_bpf_instance), `finalize_instance` (finalize_bpf_instance), `archive_instance` (archive_bpf_instance), `delete_instance` (delete_bpf_instance), `change_instance_owner` (change_bpf_instance_owner), `set_activity_performers` (set_bpf_activity_performers), `complete_activity` (complete_bpf_activity), `reopen_activity` (reopen_bpf_activity), `approve_activity` (approve_bpf_activity), `reject_activity` (reject_bpf_activity) |
| `bw_manage` | `operation` | `create_infoarea` (create_infoarea), `move_object` (move_object), `change_package` (change_package), `create_transport_task` (create_transport_task), `move_transport_objects` (move_transport_objects), `reassign_transport_task` (reassign_transport_task), `changeable_transports` (list_changeable_transports) |
| `bw_describe` | — | the catalogue, or the full parameter definition of one operation |

---

## Contents

- [Discovery & System](#discovery--system) — 6 tools
- [aDSO](#adso) — 5 tools
- [InfoObject & Hierarchies](#infoobject--hierarchies) — 7 tools
- [InfoArea, Packages & Transports](#infoarea-packages--transports) — 6 tools
- [InfoSource](#infosource) — 3 tools
- [Transformation](#transformation) — 10 tools
- [DTP (Data Transfer Process)](#dtp-data-transfer-process) — 6 tools
- [DataSource & Source Systems](#datasource--source-systems) — 9 tools
- [CompositeProvider](#compositeprovider) — 3 tools
- [Open Hub Destination](#open-hub-destination) — 3 tools
- [BW Query — modeling](#bw-query--modeling) — 20 tools
- [BW Query — data & roles](#bw-query--data--roles) — 10 tools
- [Integrated Planning](#integrated-planning) — 13 tools
- [Business Process Flows](#business-process-flows) — 41 tools
- [Conversion Types](#conversion-types) — 2 tools
- [Process Chains — authoring](#process-chains--authoring) — 15 tools
- [Process Chains — monitoring](#process-chains--monitoring) — 3 tools
- [Requests, Runtime & Remodeling](#requests-runtime--remodeling) — 7 tools
- [Push API](#push-api) — 2 tools
- [General](#general) — 4 tools

---

## Discovery & System

### `bw_search`
Search BW objects by name or description. Supports wildcards (`*`). Optionally filter by object type (`ADSO`, `IOBJ`, `TRFN`, `DTPA`, etc.) and by the time of the last change (`changed_from`, `changed_to`, a date or timestamp in UTC). BW/4HANA returns transformations and DTPs whatever their change date, and the answer says so when it contains any; BW 7.5 filters them as well.

Which type filters the search service accepts depends on the release. Where it rejects one, the search runs unfiltered and is narrowed to the requested type afterwards, and the answer says so. Analysis processes (`ANPR`) and InfoPackages (`ISIP`) are not in the search index on any release; the answer names the call that lists them instead (`bw_read_metadata_tables` with a pattern, or `bw_xref` on the provider or DataSource).

### `bw_xref`
Find all objects that reference a given BW object (where-used analysis). Use this to find Transformations and DTPs connected to an aDSO, or to find the process chain(s) a DTP belongs to (`object_type=DTPA`).

Every transformation and DTP hit carries its source and target (type and name) and its **direction** relative to the object asked about: `upstream` (feeds it) or `downstream` (fed from it). Following the upstream hits one hop at a time traces a data flow back to its DataSource.

On classic SAP BW, `bw_xref` on an aDSO, classic DSO, InfoCube, MultiProvider or InfoObject also lists the **analysis processes** that write to it (upstream) or read from it (downstream) — the backend's where-used index leaves them out. They are read through ADT DataPreview; without ADT access the list comes back without them, with a line saying they were not checked. On a MultiProvider the part providers are not where-used hits: `bw_read_metadata_tables` with `object_type="MPRO"` lists them with their type.

On every release, `bw_xref` on a provider (aDSO, classic DSO, InfoCube, MultiProvider, CompositeProvider or InfoObject) lists the **aggregation levels** built on it as `upstream`: planned values reach the provider through them. `bw_xref` with `object_type=ALVL` lists, next to the queries on the level, the InfoProvider underneath (`downstream`) and the **planning functions** on the level (`upstream`, with their function type). A lineage followed hop by hop therefore reaches the planning input of a provider. Both come from the aggregation level and planning function definitions through ADT DataPreview; without ADT access the answer says they were not checked.

For DataSources (`object_type=RSDS`): pass `source_system` — the correctly space-padded objectName is built automatically.

### `bw_system_profile` _(Read only)_
Report what the connected BW system is and which tool groups work on it. Distinguishes SAP BW/4HANA from classic SAP BW via the system's own `b4hanamode` flag, lists which REST endpoint groups the system publishes, and verifies three preconditions: whether `Accept`-header handling works (a broken one makes almost every call fail with HTTP 406 on BW 7.5 — see [bw75/BW75-SUPPORT.md](bw75/BW75-SUPPORT.md)), whether the ADT DataPreview service is reachable for this user, and whether the BICS reporting resource is implemented (classic BW publishes the endpoint without implementing it). Call it before planning work on a system whose release is not already known: the answer says which tool groups are available and, where they are not, which route to take instead. It also lists every tool the platform verdict hides, with the reason — the same verdict `tools/list` is filtered by, so the two cannot disagree.

### `bw_read_metadata_tables` _(Read only)_
Read an object definition directly from its metadata tables, via the ADT DataPreview service. Read-only fallback for the object types a system publishes no REST resource for — on classic SAP BW typically transformations and DTPs, and on every release the classic providers. Supported `object_type`: `TRFN` (including start, end, expert and field routine source code), `DTPA`, `ADSO` (load history only — structure and settings come from `bw_get_adso`), `ODSO`, `CUBE`, `MPRO`, `RSPC`, `RSPCLOG` (chain runs), `ANPR` (analysis process), and the planning objects `PLSE`, `PLSQ`, `PLCR` and `PLDS` — a process chain comes back with its steps, their variant parameters and the dependencies between them, resolved into the order the chain actually runs (the tables return the rows in no particular order, and a collector has one row per incoming link). The planning objects come through the same tool: `PLSE` (planning function — function type and its exit class, aggregation level, characteristic usage, conditions, and the parameter tree with its selections, with variable references resolved and a FOX formula returned as source code), `PLSQ` (planning sequence — steps in execution order with aggregation level, function and filter), `PLCR` (planning properties of an InfoProvider — key date, save strategy and the characteristic relationships) and `PLDS` (data slices of an InfoProvider; no release publishes a REST resource for those, so this is the only route to them on any platform). `PLCR` and `PLDS` are keyed by the InfoProvider, not by the aggregation level. `ANPR` reads an **analysis process** (APD): nodes in execution order with the object each source reads and each target writes, the edges between them with their field rules (which source field goes to which target field, and which target fields are set to a constant), filters, formulas and the ABAP of a routine node — no release publishes a REST resource for it and BW/4HANA dropped the object type, so this is the only route on any platform. A pattern such as `Z*` lists the matching analysis processes, which the BW search index does not contain. `ISIP` reads an **InfoPackage** (classic SAP BW only): DataSource and source system, the file settings — location, name, type, and the separator and escape characters decoded from their hex form with the raw value alongside — the selections with any dynamic time selection, OLAP variable or ABAP routine (the routine code included), deletion settings, the process chains that run it, and the load history from `RSREQDONE` with the update mode of each run. The update mode of the definition itself is not held in any relational column and is reported as not readable; a local-workstation file is flagged as unschedulable. Passing a DataSource name instead of an InfoPackage id lists that DataSource's InfoPackages. `RSPCLOG` reads process chain **runs** (the definition stays `RSPC`): a chain name gives the run history newest first plus the steps of the newest run, a 25-character log id gives that run's steps with status, start, duration and process variant, and a pattern such as `Z*` gives the last status of every matching chain. Status codes come back as the raw letter plus its colour and meaning. Classic DSOs, InfoCubes and MultiProviders list each InfoObject with its kind, data type with length and a text in the logon language, characteristics and key figures apart; a MultiProvider also names the part providers each InfoObject is identified in. `TRFN` shows the global declarations of the routines (`globalPart`, `globalPart2`) ahead of the routines. For an `ANPR` reading a query, the query source lists its output fields with the structure element and key figure behind each generic `KYF_000n`. A MultiProvider lists its part providers with their type (`CUBE`, `ODSO`, `ADSO`, …), so each can be passed on directly, and a provider read under the wrong type names the type it exists as. InfoCubes and DataStore objects additionally report their **load history**: request, status, update mode, start time, user, duration, records transferred and added, and the source. On classic BW that is the only way to see load status at all, since the manage API behind `bw_list_requests` does not exist there. Requires ADT authorization for the calling user; prefer `bw_get_transformation` where the REST endpoint exists.

### `bw_list_contents` _(Read only)_
Navigate the BW repository tree. Pass a path such as `""` (all InfoAreas), `"area/MYAREA"` (InfoArea contents), `"hcpr/CP_NAME"` (CP sub-folders), or `"adso/ADSO_NAME/trfn"` (Transformations on an aDSO). Each entry includes `children_path` to drill down further.

### `bw_get_dataflow` _(Read only)_
Read the complete structural data flow of a BW object — all connected sources and targets resolved recursively through Transformations, DTPs, InfoSources, aDSOs, DataSources, CompositeProviders, and InfoObjects. Mirrors the Eclipse BWMT Transient Data Flow view. Supports direction (`upwards` / `downwards` / `both`) and configurable depth. Note: routine-based lookups (ABAP/SQLScript) are not reflected — only structural BW dependencies.

---

## aDSO

### `bw_get_adso`
Read the full structure of an aDSO — fields, key fields, settings, version state. The modelling type is shown with the `adso_type` preset that creates it. On a classic release a compressing staging aDSO and a standard aDSO without change log carry the same settings; both are named then.

### `bw_create_adso`
Create a new aDSO. Supports two modes: `from_template` (copies structure from an existing aDSO) or `empty`. Supports all aDSO type presets including write-interface (`pushMode`). The result names the type the server kept (`adso_type`) and warns if it differs from the requested preset.

### `bw_update_adso`
Modify an existing aDSO. Actions:
- `add_field` — add an InfoObject-backed field
- `add_pure_field` — add a field-based (pure) field without an InfoObject
- `remove_field` — remove a field together with its key, partition, hash key, index and criteria entries; a field other fields are compounded to, or take their unit from, is refused until those are removed too
- `manage_keys` — set the key fields; a field that does not exist, a key figure, an aggregating field or a data type that cannot be key is refused, and the compounding parents of a key field are added
- `manage_partitions` — replace the partitioning: static ranges on a key field (any characteristic field in a data mart), or dynamic partitioning on a time characteristic or date field with a granularity; an empty `partitioning` removes it
- `update_field_properties` — change aggregation, SID determination mode, fixed unit or currency, the field group or the description of one field
- `update_settings` — change the aDSO type, its sub-options (change log, snapshot, unique records), planning mode, write interface, data tiering (`temperature_schema`) or the description Also the switches `external_hana_view`, `log_read_access` and `odata`, and the technical settings `memory_optimized_key`, `suppress_compound_index` and `expected_row_count`.
- `update_structure` — secondary indexes (`indexes`, the complete list, up to 16), hash partitioning fields of an aDSO without a key (`hash_fields`), criteria (`criteria`: per field the value or range the aDSO holds), field groups (`field_groups`: add, rename, remove), changes to fields that are not based on an InfoObject (`change_fields`: new name, data type, length, precision, scale, conversion routine), and rules that fill fields from the data that exists (`initialize_fields`: a constant or another field). A renamed field keeps its data; a rename that keeps data cannot change type or length in the same step. When the aDSO holds data, activating such rules creates a remodeling request in place of converting the tables — run it with `bw_run_remodeling`

`add_field` brings along what an InfoObject cannot stand without — the compounding parents of a characteristic and the unit InfoObject of a key figure — and gives each field the SID determination mode of its InfoObject type. A type change is written as a whole and drops what the new type cannot carry (key definition, partitioning); the answer names everything that was added or removed along the way.

Partition bounds are values in internal format (a date as `20260131`); a partition covers [low, high), and overlapping or reversed ranges are refused with the server's message. A classic BW release takes the bounds in external format instead.


Field groups: `dimension` takes the bare group name — `"__KEYFIGURES"`, `"DATA"`, whatever the aDSO declares — on `add_field` and `add_pure_field` to create the field in that group directly, and under `properties` on `update_field_properties` to move an existing one. Group names are defined per aDSO; an unknown name is rejected with the declared groups listed. The current assignment is the `DIM` column of `bw_get_adso`.

### `bw_set_adso_planning_mode`
Switch a planning-enabled aDSO between interactive planning and loading, as the toggle in the BW/4HANA Cockpit does. In planning mode the aDSO accepts no loads. The mode is read before and after the switch, the second time from a new session, because the session that switched keeps reporting the old mode; when BW accepted the switch but the mode did not change, the answer is an error. `bw_get_adso` shows the current mode. Not a modeling change: no lock, no transport, no activation. For a switch at load time inside a process chain use `bw_add_process_chain_plswitch`. BW/4HANA only.

### `bw_delete_adso_data_all`
Empty an aDSO completely — the rows of the inbound table, the active table and the change log, and all its requests — in one run and for any number of requests, as "delete data from all tables" in the BW/4HANA Cockpit does. Without `confirm: true` nothing is deleted: the answer is a preview with the requests per storage and the rows per table. The deletion cannot be undone. `delete_archive` also deletes what the aDSO has archived with a data archiving process; data in its cold tier is deleted either way.

An aDSO in planning mode is refused; switch it to loading with `bw_set_adso_planning_mode` first. BW deletes in a background job and the call waits for it, about a minute even for little data; afterwards the aDSO is read back, and the answer says whether anything is left. When the call is cut off, the job goes on and may not even have started: wait two minutes and look at the preview before repeating it. The counts need authorization for the ADT data preview; without it the preview only says whether there are requests. BW/4HANA only.

Which deletion to use: `bw_delete_adso_data_all` to empty the aDSO, for example before a key change; `bw_delete_adso_data_selective` for records by condition, which leaves the requests in place; `bw_delete_request` for single load requests.

### `bw_delete_adso_data_selective`
Delete the records of an aDSO that match conditions on its characteristics, as the selective deletion of the BW/4HANA Cockpit does, or only count them. Simulates by default; pass `simulate: false` to delete. The conditions are select-option rows per field: several rows on one field are combined with OR, rows on different fields with AND. When the aDSO has a key, only key fields are accepted, and an invalid field is answered with the fields that are allowed. A deletion without any condition is refused. BW decides from the aDSO type which tables are affected; the answer sums the records over them and lists BW's message for each one. Values must be in external format — BW accepts an internal value as well but it matches nothing, which is why the tool simulates first. BW/4HANA only.

---

## InfoObject & Hierarchies

### `bw_get_infoobject`
Read an InfoObject definition (Characteristic or Key Figure).

### `bw_create_infoobject`
Create a new InfoObject. Supports:
- **Characteristic (CHA):** all data types (CHAR, NUMC, DATS, TIMS, SNUMC), with or without master data and texts, with compound parent InfoObjects, with referenced InfoObject, and the lower case flag (`lower_case`)
- **Key Figure (KYF):** all types (NUM, AMT, QTY, DAT, INT), all aggregations (SUM, MAX, MIN)
- **Unit (UNI):** a currency or a unit of measure InfoObject (`unit_type`), which a key figure takes its unit or currency from
- **XXL:** an InfoObject for long text or binary content (`xxl_data_type` STRG, SSTR or RSTR, `mime_type`), used as XXL attribute of a characteristic

Created as inactive — activate with `bw_activate`.

An amount or quantity key figure gets its currency or unit either fixed (`fixed_currency`,
`fixed_unit`) or per record from a unit characteristic (`unit_currency_infoobject`, e.g. the
currency or unit-of-measure characteristic). One of the two is needed for activation; they exclude
each other.

`lower_case` switches off the permitted-character check (RSKC) for the characteristic, which is
what makes values holding lower case letters or umlauts loadable at all. Without it such a value
passes the load itself — a push even answers HTTP 204 — and is only rejected later, when the
request is activated.

### `bw_update_infoobject`
Change the description, the lower case flag (`lower_case`), or the attribute list of an existing
Characteristic; set `fixed_unit` / `fixed_currency` on a Key Figure, or `unit_currency_infoobject`
to take the unit or currency from a unit characteristic instead (a fixed one is removed). Supplying `attributes`
replaces the whole list (`[]` removes all of them); omitting it leaves the attributes untouched.
The lower case flag can be changed on a characteristic that is already used by a provider holding
data — a request that failed activation on such a value can then be activated again.

An attribute can be a characteristic, time characteristic, unit or key figure; only a characteristic or
time characteristic that is not attribute-only can be a navigation attribute, and `time_dependent` works
for display and navigation attributes alike. The compounding parents of an attribute and the unit
InfoObject of a key figure attribute come along and are reported. Master data (`with_master_data`), texts
(`with_texts`, `short_text`, `medium_text`, `long_text`, `extra_long_text`, `texts_language_dependent`,
`texts_time_dependent`) and hierarchies (`with_hierarchies`, `hierarchy_version_dependent`,
`hierarchy_time_dependency`, `hierarchy_intervals`, `hierarchy_reverse_sign`) are switched per parameter.

Further settings of a **characteristic**: `data_type`, `length`, `output_length` and `conversion_routine`; `usable_as_infoprovider`, which offers a characteristic with master data as a provider of its own; `compound_infoobjects`, the complete list of compounding parents; the switches `high_cardinality`, `authorization_relevant` and `attribute_only`; `display` and the three filter value settings of a query (`filter_values_query_definition`, `filter_values_query_execution`, `filter_value_display`); `xxl_attributes`, the complete list of XXL attributes. A navigation attribute takes texts of its own (`navigation_description`, `navigation_short_description`), `authorization_relevant` and its position in the value help (`f4_help_order`).

Further settings of a **key figure**: `aggregation` (SUM, MIN, MAX, NO2), `exception_aggregation` with `exception_aggregation_reference`, `data_type`, `high_precision`, `decimal_places` and `display_scaling`. The rules of the modeling tools apply before anything is written: a date or time key figure only takes the minimum or the maximum, an exception aggregation differs from the standard aggregation and needs its reference characteristic, a key figure without aggregation has none, and each key figure type has its two data types.

Whether a change of data type, length or compounding is possible with the data that exists is decided by the activation; a refused activation is reported with the server's messages.

The call saves and activates. When BW refuses the activation, the answer says so with the server's
messages: the change is then saved in the inactive version and the active version is unchanged.

### `bw_get_hierarchy` _(Read only)_
Without `hierarchy_name`, the hierarchies of a characteristic with version, validity, levels and node
count. With it, the tree: every node with its type (text node or characteristic value), name, text and
node id, indented by level. Under a time-dependent hierarchy structure a node that is not valid for all
time shows its validity. The tool to find the node to filter on in `bw_query_data`, and to read a
tree before changing it. BW/4HANA only.

### `bw_create_hierarchy`
Create a hierarchy for a characteristic with hierarchies switched on and activate it. The tree is passed
nested: a text node `{ "text_node": "NAME", "text": "...", "children": [...] }` groups other nodes, a
value node `{ "value": "..." }` is a value of the characteristic and may have children of its own. A
value is taken as given, blanks included. Each node appears once in a hierarchy. Where the hierarchy
structure of the characteristic is time-dependent, a node takes `date_from` and `date_to` (`YYYY-MM-DD`,
by default valid from 1000-01-01 to 9999-12-31) and may appear again for a period that does not overlap.
`activate: false` keeps it as revised version. Not for hierarchies that are time-dependent as a whole or
version-dependent. BW/4HANA only.

### `bw_update_hierarchy`
Change the description and/or the tree of a hierarchy, then activate it. The tree is replaced as a
whole: read it with `bw_get_hierarchy`, change it, and pass the complete new tree in the form
`bw_create_hierarchy` takes, the validity of the nodes included where the hierarchy structure is
time-dependent. The hierarchy keeps its id, so the queries that use it keep working. When the change
cannot be saved, the active version stays as it was and no revised version is left behind.
BW/4HANA only.

### `bw_delete_hierarchy`
Delete a hierarchy, or with `version: "M"` only a pending revised version of it. BW/4HANA only.

---

## InfoArea, Packages & Transports

### `bw_get_infoarea`
Read an InfoArea definition — name, label, parent area, object status.

### `bw_create_infoarea`
Create a new InfoArea. Immediately active after creation, no activation step needed.

### `bw_move_object`
Move any BW object (aDSO, InfoObject, InfoArea, etc.) to a different InfoArea. With `position: "before"` an InfoArea is placed before the target on its level instead of inside it; next to a top-level InfoArea this moves it to the top level of the tree, which has no InfoArea of its own to move into.

### `bw_change_package`
Reassign an existing BW object to a different package (Development Class) and record the change on a transport request via the CTO write endpoint. A single write, no activation — afterwards the object is inactive and must be re-activated with `bw_activate` (passing the same transport). For DataSources (`object_type="RSDS"`) `source_system` is mandatory (compound key) and the applied package is verified by re-reading the DataSource. Verified for `TRFN` and `RSDS`; other TLOGO types use the same mechanism but are not trace-verified.

### `bw_create_transport_task`
Add a task (sub-request) for a user to an existing workbench transport request.

### `bw_move_transport_objects`
Move objects recorded on one transport task to a task of another request, "Move to another Request or Task" in Eclipse. `objects` names them by `type` and `name`; `all_objects` moves everything and leaves the empty task behind. All objects are moved or none, and the lock on each object moves along. Given a request as `target`, its modifiable task of the same owner is used if there is exactly one. An unclassified target task becomes a development task. SAP moves objects between different requests only, not between two tasks of the same request. The objects themselves are neither changed nor activated. BW/4HANA on SAP_BASIS 7.56 or higher.

### `bw_reassign_transport_task`
Place a task with everything recorded on it under another transport request, "Reassign Task" in Eclipse. Task number, owner, objects and locks stay. Task and target request must be modifiable. BW/4HANA only.

### `bw_list_changeable_transports`
List transport requests and their tasks via the BW transport state (`cto/check`).

---

## InfoSource

### `bw_get_infosource`
Read an InfoSource (TRCS) structure — label, InfoArea, version status, the aggregation and DataStore-like switches, the owning object of a generated InfoSource, and the fields in their order. Each field comes with data type, length, precision and scale, key flag, InfoObject and its type, conversion routine and unit or currency field.

### `bw_create_infosource`
Create a new InfoSource, empty or with the fields of a template: an aDSO, a CompositeProvider, a DataSource, an InfoObject (attributes, texts or hierarchy) or another InfoSource.

### `bw_update_infosource`
Change an InfoSource; everything not named stays as it is.

- `description`, `aggregation`, `datastore_like` — the description and the two switches. Turning `datastore_like` on adds the record mode field if it is missing; that field cannot be removed while the switch is on.
- `fields` — add fields at the end. An InfoObject field needs `infoobject_name` only: type, length, text and conversion routine come from the InfoObject, its compounding parents and the unit InfoObject of a key figure are added with it, and a non-cumulative key figure is refused. A plain field takes `name`, `type`, `length` or `precision`/`scale`, `label`, `conversion_routine` and, for an amount or quantity, `unit_field`. A field that exists already is refused.
- `change_fields` — change existing fields. A plain field can be renamed (`new_name`; key and unit references follow) and given another text, type, length, precision, scale, conversion routine or unit field. `infoobject_name` binds a field to an InfoObject; an empty `infoobject_name` turns an InfoObject field into a plain field of the same type and text.
- `remove_fields` — delete fields. A field that is the unit field of another one, or the compounding parent of a characteristic that stays, is refused.
- `key_fields` — the complete key in key order; the key fields move to the front of the field list. Key figures and fields of type CURR, QUAN, FLTP, STRG, SSTR, RSTR or RAW cannot be key fields.
- `field_order` — the fields that come first, in this order; the others follow in their present order.

Field names of plain fields start with a letter and contain no two underscores in a row. The text, type and length of an InfoObject field cannot be changed, they belong to the InfoObject.

An InfoSource stores neither an aggregation nor a fixed unit or currency for a plain field. The server does not return the conversion routine of a plain field and drops it with the next change of the InfoSource; pass `conversion_routine` again for every plain field that has one.

---

## Transformation

### `bw_get_transformation`
Read a Transformation structure including all field mapping rules, routines, source, and target. A rule into a target key figure shows its aggregation type (`{AGGREGATION: SUM}`, `MOV`, …); on a classic release `bw_read_metadata_tables` with `object_type="TRFN"` shows it the same way. Transformation names are UUID-like keys — use `bw_xref` on the target aDSO to find them.

### `bw_create_transformation`
Create a new Transformation. Supports all source types (aDSO, InfoSource, DataSource/RSDS) and all target types (aDSO). For InfoObject (`IOBJ`) sources or targets, set `source_object_subtype` / `target_object_subtype` to select the facet — `TEXT` (text table), `ATTR` (attributes / master data), or `HIER` (hierarchy). Can copy structure from an existing Transformation. In a transportable package, `transport` records it on the given request; `activate: true` activates it in the same call, and the answer then carries the activation messages.

### `bw_update_transformation`
Modify field mappings in an existing Transformation, changing the type of the rule of a field from whatever type it has now, as the rule editor of the modeling tools does:
- Map a source field to a target field (StepDirect). A target that is a time characteristic gets a time conversion (StepTime) instead — the only assignment the modeling tools offer there; `rule_type: "time"` asks for one explicitly and is refused for any other target. Whether the two time characteristics convert into each other (a month from a day, a year from a month) is checked by the server on activation
- Convert a rule to an AMDP field routine (StepRoutine) from any type. Every source field the rule has stays and is wired into the routine; `source_field` and `additional_source_fields` add further ones, and a rule without any source needs `source_field`. A rule that already is a routine keeps its class and method, which is how source fields are added to an existing routine
- Set a constant (StepConstant) on a target field from any rule type
- Derive the record mode from an ODP delta with `rule_type: "odq_mode"` (StepODQMode): the record mode target is filled from the change mode and the entity counter fields the DataSource delivers. This is the rule the server proposes for such a source; the rule type puts it back after the record mode was set to something else, and a rule of this type can be changed to any other. Refused for any other target and for a source that lacks one of the two fields
- Read a value from an InfoObject or a DataStore object (StepRead, lookup). The read step gets one input per key field of the lookup object, each bound to a source field, as the read dialog of the modeling tools does: a key field takes the source field of its own name, `lookup_key_mapping` names the others, and `source_field` alone feeds the InfoObject itself or the one key still open. A key without a source is refused before anything is written, because the activation check would refuse it. A DataStore object can be read from only with direct update, or with activation and a change log (a staging aDSO without change log cannot); the tool refuses any other before anything is written, with the reason
- Options of a lookup: for an InfoObject with time-dependent attributes `lookup_time_dependency` chooses the key date — the date of the load (`current_date`, the default), a fixed date (`constant_date` with `lookup_time_value` as YYYYMMDD), or a date from the record (`start` / `end` with `lookup_time_value` naming the source field, which becomes a further input of the rule). For a DataStore object `lookup_error_handling` chooses what happens when nothing is found: an error message, or a constant given in `lookup_error_constant`. An option that does not apply to the lookup object is refused
- Remove a mapping with `rule_type: "no_update"`: a key field becomes StepInitial (filled with its initial value), any other field StepNoUpdate — the only reset the modeling tools offer for either kind
- A rule that maps a key figure together with its unit or currency keeps the unit half when the key figure's type changes — BW couples the two as soon as the transformation allows currency and unit handling; the unit half itself is changed through the key figure, or given a rule of its own by mapping the key figure without `unit_source_field`. A rule with a currency or unit conversion step is refused until the conversion is removed. A field that had no mapping and gets one is added to the field list of the END routine, when there is one
- Set or change the formula rule of a target field (StepFormula) — every operand of the expression is registered as a source of the rule, so a formula over several source fields works, and the formula text of an existing formula rule can be replaced
- On a key figure with a currency or unit, a direct, formula or constant rule takes the value over unconverted. With `conversion` a direct rule converts it instead — `type` `"currency"` with a currency translation type or `"unit"` with a unit conversion type, given as `name`. The name is checked against the conversion types defined on the system; the source currency or unit comes from `source_unit_field`, else from the source key figure's own unit reference, and a conversion type with a fixed source needs neither
- `conversion` also goes with `rule_type: "formula"` and `"routine"`: the value is converted behind the formula or routine, and a converting rule that becomes a formula or routine keeps its conversion. A source key figure with a fixed currency or unit supplies it itself. A conversion type that ends in another currency or unit than the fixed one of the target is refused, and a conversion the server does not keep is reported as a failure, not as a success
- Set the aggregation type of a rule into a target key figure with `aggregation`: `SUM` (summation), `MOV` (overwrite), `MIN`, `MAX` or `NOP` (no aggregation). It decides what happens when several source records end up in one target record — in an aggregating transformation a key figure on `MOV` keeps one record per group without any error. Given with only `transformation_name` and `target_infoobject`, it changes the aggregation and leaves the rule as it is; given with a rule change, both are saved together. Possible values are `MOV`, `NOP` and the key figure's own aggregation (`SUM` for a key figure without one): `MIN` or `MAX` only for a key figure that aggregates that way, and `MOV` not into a data mart DataStore object; BW would otherwise keep a different value without a message, so anything else is refused with the possible values. A characteristic, an unknown field and a target field whose aggregation the target fixes are refused

### `bw_set_transformation_routine`
Set a field routine, start routine, or end routine on a Transformation. Supports both ABAP and AMDP (SQLScript). The routine code is written in combination with an ADT MCP server.

### `bw_set_transformation_expert_routine`
Write the code of an existing Start/End/Expert routine into the Transformation master so it survives activation and transport. Unlike a raw `WriteSource` on the generated class, this re-saves the master and keeps the routine code transport-stable.

### `bw_set_transformation_routine_fields`
Edit the list of target fields the global END routine writes. Requires an existing END routine. Pass exactly one of `fields` (the complete set the routine should write) or `exclude_fields` (all target fields except these); neither, both, an unknown field name, or an empty resolved set is rejected. Does not activate — returns a `lock_handle` for `bw_activate`. With `routine_type: "start"` the list is the source fields the START routine reads; BW keeps every source field a rule reads in that list, and the answer names the ones it kept.

### `bw_delete_transformation_routine`
Remove an existing routine from a Transformation field.

### `bw_set_transformation_runtime`
Switch the Transformation runtime between ABAP and HANA (AMDP). The current runtime is read from the active version, the change is activated automatically, and the result is verified against the active version — no separate `bw_activate` call is needed. If the switch does not persist (e.g. the server refuses HANA runtime for this transformation), the tool returns an error instead of a false-positive success.

### `bw_update_transformation_settings`
Change the settings of a Transformation that are not rules. Only what is passed changes, and nothing is saved when every value is already in place:
- The switches of the transformation: `initialize_null_values` (null values of the source arrive as initial values), `enable_inverse_routines`, `error_handling_in_routines`
- `allow_currency_unit_conversion`, the currency and unit handling. BW keeps a key figure and its unit or currency field in one rule while it is on and in two while it is off, and resets every rule that is in the other form when the switch alone is flipped. The tool therefore reshapes the rules in the same save: switching on merges the rule of the unit into the rule of its key figure, switching off gives the unit a rule of its own from the field it was filled from and drops conversions. The answer lists each of these changes
- `target_options` per target field: `perform_conversion_exit` — for a field with a conversion routine, and not while its rule leaves it without update — and `master_data_check`, for a field BW names a master data object for; `rule_description` sets the description of the rule that fills the field
- `semantic_group_fields`: the complete list of source fields the extraction is grouped by, so records with the same values in them stay in one package; an empty list removes the grouping

Returns `lock_handle` for `bw_activate`.

### `bw_update_transformation_rule_group`
Add, rename or remove a rule group of a Transformation, or list its groups. A rule group is a further set of rules on the same source and target; every group writes its own records, which is how one source record becomes several target records.
- `action: "add"` with `description`: the key fields of the new group follow the rules of the standard group, every other field starts without a mapping
- The rules of a group are set with `bw_update_transformation` and its `rule_group` parameter; a field that still follows the standard group gets a rule of its own by the change, and `action: "use_standard_rule"` with `target` makes it follow the standard group again
- `action: "rename"` and `action: "remove"` take `group`, the description or the id of the group. The standard group, the technical group and the group of the global routines are not removed
- `bw_get_transformation` names the groups and marks each of their rules

Returns `lock_handle` for `bw_activate`.

---

## DTP (Data Transfer Process)

### `bw_get_dtp`
Read the full definition of a single DTP — source, target, transformation reference, extraction settings (mode, package size), and all filter fields including value selections and routine code. DTP names are UUID-like keys — use `bw_xref` or `bw_get_dtps` to find them. `format: "raw"` returns the unmodified XML.

### `bw_get_dtps`
List all DTPs that depend on a given BW object or Transformation.

### `bw_create_dtp`
Create a new DTP on a Transformation. Source and target are derived from the Transformation automatically. For a DataSource source, set `source_type="RSDS"` and pass `source_system`. For an InfoObject target (`target_type="IOBJ"`), select the loaded sub-object with `target_object_subtype` — `ATTR` (attributes / master data, default), `TEXT` (texts), or `HIER` (hierarchies).

### `bw_run_dtp`
Start (execute) a run of an existing, active DTP. Returns the new run request id (an RSPM TSN) that can be passed directly to `bw_get_request` for monitoring.

### `bw_update_dtp`
Update a DTP — description, value filters on fields, and extraction mode (`extraction_mode` = `full` / `delta`). Note: switching between Delta and Full has BW delta-init implications — a later delta load may require re-initialization.

### `bw_set_dtp_filter_routine`
Set an ABAP routine filter on a DTP field. The generated routine's inactive version is syntax-checked before activation — broken code is reported with the ABAP messages and the DTP is left unchanged, instead of being falsely reported as activated.

---

## DataSource & Source Systems

### `bw_list_source_systems` _(Read only)_
List all logical source systems (LSYS) registered in the BW DataSource structure. Optionally filter by type (`ODP_BW`, `ODP_SAP`, `ODP_CDS`, `ODP`, `FILE`). Each entry includes `children_path` — pass it directly to `bw_list_datasources` as `source_system`.

### `bw_get_source_system` _(Read only)_
Read the metadata of a single logical source system — type, description, and connection details. For ODP systems: context, destination, validity flags. For HANA systems: remote source, database, schema, SDI adapter.

### `bw_list_datasources` _(Read only)_
List all DataSources available under a logical source system. Recursively traverses the full APCO hierarchy. Each DataSource entry includes name, description, status, and the full `apco_path` (ordered list of application component titles from root to the DataSource). Output format: `text` (default table) or `raw` (XML feed bodies).

### `bw_get_datasource` _(Read only)_
Read the complete structure of a DataSource (RSDS): metadata (status, delta type, direct access, application component, package, timestamps), all fields with type, length, transfer flag, key flag, position, selection options, conversion exit, and unit/currency reference, plus active adapter configuration (ODP, HANA, File, CSV). Output format: `text` (default human-readable summary) or `raw` (XML from BW). A DataSource without a delta process shows `none (full loads only)`; one without an active adapter says so, and a classic file DataSource points to its InfoPackages, where the file settings are kept.

### `bw_list_remote_entities` _(Read only)_
List what a source system offers as a DataSource basis — the value help the DataSource wizard shows. On a HANA source system (local schema, SDA, SDI): the remote entities (HANA views / virtual tables); each `technical_name` binds into `bw_create_datasource` as `hana_entity`. On an ODP source system: the ODPs of its context with semantics (facts, attributes, texts, hierarchies) and description; each `odp_name` binds into `bw_create_datasource` as `odp_name`. Other source system types are refused.

### `bw_create_datasource`
Create a DataSource (RSDS) from the server's field proposal, leaving it inactive. On a HANA source system (local schema, SDA, SDI) it is based on a remote entity (`hana_entity`); on an ODP source system of any context (BW, SAPI, ABAP CDS and others) on an ODP (`odp_name`, e.g. `OBJECT_NAME$F`), and the DataSource type follows the ODP semantics. The server derives the complete field and segment structure, delta process and adapter from the source object — no field, key or partitioning editing. The source object is looked up first: a missing or ambiguous ODP and an unsupported source system type are refused before anything is created. Local objects only (`$TMP`), no transport handling. Take the source object from `bw_list_remote_entities`. Activate separately with `bw_activate` (`object_type` "rsds").

### `bw_replicate_datasource`
Replicate an existing ODP or HANA DataSource from its source object, as "Update DataSource" does in the modeling tools: fields the source added are taken over and transferred, fields it dropped are removed, and types, keys and the delta process follow the source. Fields that existed keep their transfer flag. Returns the added, removed and changed fields and activates the DataSource afterwards (`activate: false` leaves it inactive). With `check_only` nothing is changed — use it to find a DataSource that lags behind its source. Transformations reading the DataSource need a rule for each new field afterwards (`bw_update_transformation`).

### `bw_change_datasource_delta`
Change the delta process of a DataSource (`deltaProperties`). Full read-modify-write; leaves the object inactive for a separate `bw_activate`.

### `bw_set_datasource_fields`
Set the transfer flag of one or more DataSource fields (`fieldProperties@transfer`) and/or the segment `language_field`. At least one of `fields` / `language_field` must be given.

### `bw_preview_datasource` _(Read only)_
Fetch a live data preview from a DataSource. Resolves field names automatically and renders a formatted table. Parameters: `datasource_name`, `source_system`, `records` (default 20).

---

## CompositeProvider

### `bw_get_composite_provider` _(Read only)_
Read a CompositeProvider (HCPR) — view node type (Union/Join), source providers with input mapping counts, all fields with their field group (`dimension`) and, for InfoObject-bound fields, their `name_usage` and the navigation attributes switched on (`navigation_attributes`, named `<FIELD_IOBJ>__<ATTR_NAME>`), the declared field groups with label and field count, join conditions, and temporal join details. A field with `name_usage` `"unique_name"` is found by a query only under `<prefix>-<FIELD>`, not under its InfoObject name; `fields.unique_name_count` says whether there are any.

### `bw_create_composite_provider`
Create a CompositeProvider. Without `copy_from`, a view node of the given type with the listed source providers attached — entity only, so give them their mappings afterwards with `bw_update_composite_provider` action `update_mapping`. A Union node may be created empty; a Join node must be created with its sources, since a join node without inputs makes the server dump. With `copy_from`, the server copies view node, inputs and mappings from an existing CompositeProvider. The result is inactive.

### `bw_update_composite_provider`
Change a CompositeProvider. `add_field` / `remove_field` for fields, `add_input` / `remove_input` / `replace_input` for source providers, `update_mapping` for one input's complete mapping list (omit the mappings to map every source field one to one), `update_join` / `remove_join` per input pair, `update_fields` / `update_group` for field groups and name usage, `update_navigation_attributes` for the navigation attributes of a field, and `update_settings` for description, stackable, default node and aggregation behaviour. Every action returns a `lock_handle` that `bw_activate` needs — an HCPR cannot be activated without it. With `new_field_name` it renames one field (mappings and references follow; a field exposed under its InfoObject name needs `name_usage` `unique_name`, which the same call can set), with `field_description` it gives fields a description of their own.
- `update_filter` sets or removes the SQL filter of the view node (`filter_expression`, written over the fields of the CompositeProvider); `bw_get_composite_provider` returns it as `filter_expression`. In `update_join`, a key pair takes an `operator` other than equality; such a pair gets a target field on each side in place of a common one

Fields the tool creates are ready for a query: a field named after its InfoObject uses that InfoObject directly by name (`name_usage` `"direct"`), and every new field goes into the field group `CHARACTERISTICS` or `KEYFIGURES`. `name_usage` (`"direct"` / `"unique_name"`) and `dimension` (a field group) change that for all fields one call creates, or per entry in `mappings`. Two fields cannot use the same InfoObject directly; the second is refused. Technical fields of the source (record count, currency/unit dimension, the request fields of an aggregation level, the InfoProvider characteristic of a CompositeProvider) and its navigation attributes are left out of auto-mapping.

`update_fields` takes the fields in `info_object_name` and moves them into `dimension` and/or switches them to `name_usage`. `update_group` creates the group named in `dimension` (with `label`), relabels it, or renames it to `new_dimension_name` together with its fields. A group other than `CHARACTERISTICS` / `KEYFIGURES` must be created before fields are put into it; an unknown group is refused with the declared groups listed.

`update_navigation_attributes` switches navigation attributes of the one field in `info_object_name` on (`enabled` true, the default) or off (`enabled` false). Name them in `navigation_attributes` by attribute name or as `<FIELD_IOBJ>__<ATTR_NAME>`; only navigation attributes of the field's InfoObject qualify, and an unknown name is refused with the offered ones listed. In a union every part provider that supplies the field must deliver the attribute as well: an aDSO does, an aggregation level or a CompositeProvider below only when it lists the attribute as a field. The result names the parts that cannot (`unsupported_parts`), since activation would refuse them. A CompositeProvider with a navigation attribute switched on lists it as a field, and an aggregation level on it takes it over as a characteristic of the same name; such an aggregation level cannot itself be a part provider of another CompositeProvider.

Joins: both sides of a join key need a common target field. `update_join` maps the right key onto the field the left key feeds, creating it if needed, and names it in the answer; a key that leaves the condition is fed by the left input only again, since in a join only a key field may be fed by both sides. `remove_join` empties the last join of a node instead of removing it. `remove_input` leaves the removed input's fields in place so a replacement input can feed them — auto-mapping reuses fields no input feeds — and the join condition has to be set again afterwards. `replace_input` does both in one step: the new provider takes the place of the input, mappings stay where it has a field of the same name, the join follows, and the answer lists the mappings it dropped.

SAP HANA views: `provider_name` of `add_input` and `replace_input` also takes a calculation, analytic or attribute view of the SAP HANA repository, written `<package>::<view>`. The fields of the view become plain fields of the CompositeProvider with the ABAP data type that matches their SAP HANA type; fields of a type without one (large objects) are left out. A mandatory input parameter of the view has to be mapped like a field and becomes a parameter of the CompositeProvider with the same default. BW does not accept a view it generated itself, such as the external SAP HANA view of an aDSO. `bw_get_composite_provider` shows the view of such an input as `hana_view`.

Temporal join: `update_temporal_join` makes the join of a CompositeProvider with one join node temporal, so that its inputs are joined for the time their records are valid. A characteristic input with time-dependent attributes takes part with its validity by default; with `input_alias` and `time_dependent_fields: false` its attributes are read as of a key date instead. An aDSO input takes part with `valid_from_field` and `valid_to_field`, two of its date fields that hold the validity of a record, and `key_date_field` names the date field the time-dependent inputs are read for; an empty text removes either. A characteristic has to be usable as an InfoProvider to be an input (`usable_as_infoprovider` of `bw_update_infoobject`). The join needs at least one input that takes part with its validity; when the last one is taken out the join is an ordinary join again, and `temporal_join: false` does that in one step. `add_input`, `remove_input` and `replace_input` keep a temporal join in step; `insert_node` and `remove_node` are refused on it, and so is an SQL filter: BW allows no filter on a temporal join. `bw_get_composite_provider` returns `temporal_join` and, per input, the choices in `temporal_join_details`.

View nodes: a CompositeProvider is a tree of view nodes, each with its own fields and inputs; an input is a provider or the node below, and the fields of the default node are the fields of the CompositeProvider. `insert_node` puts a `join`, `union`, `projection` or `aggregation` node (`node_type`) above one input (`input_alias`) or, without it, above the default node, which makes the new node the default node. The new node gets the fields that input fed; a join node takes its second input with `provider_name` and needs its mappings and join condition set afterwards. `remove_node` takes a node out with the nodes below it and leaves the fields above in place. Every other action works on the node named in `node`, the default node if omitted; an input that is a node has the node name as its alias and is mapped with `update_mapping` like a provider. `bw_get_composite_provider` lists all nodes in `view_nodes` and takes `node` to show another one than the default node.

Currency and unit: an amount or quantity needs its currency or unit as a field; `add_field`, `add_input` and `update_mapping` map it along when the CompositeProvider has none.

Compounding: a compounded field needs its compounding parent as a field. `add_field`, `add_input` and `update_mapping` add and map the parent when the CompositeProvider has none, and `remove_field` refuses a compounding parent and the common target field of a join condition while they are needed.

---

## Open Hub Destination

### `bw_get_open_hub` _(Read only)_
Read an Open Hub Destination (DEST) — destination type, source, DB table, InfoArea, package, status, and the complete output field list with type/length, InfoObject binding, conversion routine, compounding and key flag, plus the file properties when the destination type is FILE.

### `bw_create_open_hub`
Create an Open Hub Destination from a template object — an aDSO, a CompositeProvider or a query released as an InfoProvider. The fields and the key of the template are copied and the database table name is generated. A table destination takes the write mode (insert, delete and insert, overwrite), a technical key and the connection type; a file destination the file type (CSV, fixed length, XML), file name, separator and whether the file lies on the application server or the workstation. Combinations BW does not allow are refused before anything is sent. Activate with `bw_activate` (object type `dest`); the destination loads through a transformation and a DTP with target type `DEST`.

### `bw_update_open_hub`
Change an Open Hub Destination: description, the database options of a table destination, the file options of a file destination, the semantic key, the external format of fields, the RFC notification, and add, remove or rename fields. BW recreates the database table on every activation and refuses it while the table holds data, so delete the destination's requests first.

---

## BW Query — modeling

### `bw_get_query` _(Read only)_
Read a BW Query definition — variables with where each one is used, filter logic (fixed values and variable references resolved), layout with full member lists, calculated key figures with recursively resolved formulas, restricted key figures with selection conditions, exceptions, cell definitions, and query settings. Grid cells are listed with the descriptions of the two members they sit on, help cells with their formula or selection, cells with the properties set on them, and cell formulas with their operands resolved to those labels rather than to cell ids. The priorities of a query with two structures are listed per property, highest first. Each member carries its exception aggregation where one is set (`exc.agg=SUM(CHARACTERISTIC)` in the text form, `exceptionAggregation` in `raw`); a member that shows a reusable CKF reports the CKF's own setting next to it, since that is the one a formula referencing the CKF computes with. The status reflects the version that was read — a query has no activation step, and the server's own status field has been seen calling a query with a full A version inactive. Output format: `text` (default, compact human-readable summary) or `raw` (full parsed JSON). Each selection member names the key figure or calculated/restricted key figure behind it and its restrictions (`Selection:`); the header carries the query's component UID and the provider with its type and TLOGO, classic providers included. Each variable lists where the query uses it — filter, default value, the key date, a structure member, a formula, a CKF or RKF, an exception, condition or cell, or a text — and a variable referenced nowhere says so (`no use found in the query definition`) rather than leaving the reader to infer it. The settings carry the key date: the system date, a fixed date, or a variable with its name. Each characteristic in the layout that has a display hierarchy shows it on a line of its own: name or variable, active or only assigned, version, key date and the display options that differ from the default.

### `bw_create_query`
Create a new, consistent Query (TLOGO ELEM) on an InfoProvider. The package defaults to `$TMP`; with `package` and `transport` the query is created in a transportable package and recorded in the request. Without `copy_from` the query is created empty and consistent (no rows, columns, or key figures yet). With `copy_from` it is created as a full copy of an existing query (layout, filter, variables, key figures); the copy is always created on the InfoProvider of the source query, so `infoprovider` can be omitted and another one is refused before anything is created. The `infoprovider` in the result is read back from the created query.

### `bw_update_query_layout`
Edit the query layout — add/remove rows, columns, structures, and free characteristics, and move them. `add` appends a characteristic to its area, or places it with `position` (1-based, counting characteristics and structures), `before` or `after` (a characteristic of that area, or `key_figures` / `characteristics` for a structure). `move` takes a characteristic (`infoobject`) or a structure of the query (`structure`: `key_figures` or `characteristics`) to another place in its area or, with `target`, to another area; the element is carried over as it is, so its description, display settings, hierarchy, display attributes and filter stay. A structure moves between rows and columns only. Accepts an optional `transport` request number for queries on a transportable package.

### `bw_update_query_filter`
Edit the query filter — the fixed filter and the default values of a characteristic, and the key figure of a query without a key figure structure. `usage` selects the list an operation works on: `filter` (default) is the fixed filter, `default` the default values, which need the characteristic in the rows, columns or free characteristics. Each operation replaces that list for one characteristic and leaves the other list alone; `remove` clears it.

`save_as_reusable_filter` turns the fixed filter of the query into a reusable filter: it creates the filter `filter_name` (with `description`, optionally `package`) on the InfoProvider of the query from the fixed filter values of every characteristic, variables included, and makes the query use it in place of those values. Default values stay with the query. The action stands alone in a call; a query that restricts a key figure in its filter or uses a reusable filter already is refused. If the query cannot be saved, the new filter is removed again.

`use_reusable_filter` makes the query use the reusable filter `filter_name`, in place of one it uses already. The filter must be defined on the InfoProvider of the query; its variables come along and the restrictions of the query itself stay. `remove_reusable_filter` takes it out again: by default its restrictions stay in the query as restrictions of the query's own, as the modeling tools do, and with `keep_restrictions: false` they go. `bw_get_query` shows the reusable filter and its restrictions in a section of their own.

`set_values` builds the restriction from `values`, `variables` and `node_variable`, in any combination:

- A value is a single value with an `operator` (`Equal`, `GreaterEqual`, `GreaterThan`, `LessEqual`, `LessThan`, `ContainsPattern`), an interval (`high`), or an exclusion (`exclude`). A pattern cannot be a default value. `value` is the external form the characteristic shows, `internal_value` the internal one where the two differ, for example a period.
- An interval can take its bounds from variables instead of values: `variable` and `high_variable`, each with an optional `offset` and `high_offset`, for example the twelve months up to the month entered.
- `variables` lists variables that restrict the characteristic, each with an optional `operator`, `offset` and `exclude`; an excluded variable keeps the operator `Equal`.
- With `hierarchy`, the values are nodes of that hierarchy and `node_variable` restricts by a hierarchy node variable. Nodes are checked against the hierarchy before the save, `node_type` (`"text"` or `"value"`) says which node is meant where a text node and a characteristic value carry the same name, and the hierarchy is assigned to the characteristic if it has none.

`set_variable` restricts the reference characteristic of one variable, or the characteristic given as `infoobject` where the provider carries it under another name. `set_key_figure` restricts the whole query to one key figure (`key_figure`); a query with a key figure structure is refused, because its members carry the key figures. `remove` with `infoobject: "1KYFNM"` takes that restriction away again. Variables used in a restriction are embedded in the query on save, and a variable no restriction uses any longer is taken out. `bw_get_query` lists the fixed filter and the default values of a characteristic on separate lines. Accepts an optional `transport` request number.

### `bw_update_query_key_figures`
Edit the query key figures — add basic key figures, references to global RKFs/CKFs, and local formula members; set exception aggregation on formula members, display properties (decimals, scaling, hidden, sign inversion), planning properties (input readiness, disaggregation, constant selection) and the local calculation (calculate results as, calculate single values as, use single values for the result, cumulation and its direction `aggr_direction`); nest members under others and insert them at a position; remove members. Further member properties: `emphasize` highlights the values, `node_expanded` decides whether a member with child members starts expanded, `technical_name` gives the member a technical name (letters, digits, `_` and `/`, at most 30 characters, unique in the query; `false` removes it), and `set_structure_properties` takes `technical_name` for the structure itself, which can be changed afterwards but not removed. `disaggregation` is `copy`, `no`, `absolute` or `delta`; with `absolute` and `delta`, `disaggregation_reference` names the member whose values give the weights (the member itself is allowed), and `disaggregation_data_extension` names another member whose data decides which records are created — for an input-ready member, and not next to a reference to another member. `calculation_priority` (0-999) orders the formulas of a planning query in symmetrical calculation mode; the query is in that mode once an input-ready formula carries an inverse formula on itself, and the property is refused otherwise. A member restriction takes `constant_selection` for that one characteristic. An unknown property or calculation literal is refused rather than dropped. `currency_conversion` and `unit_conversion` set the currency translation or unit conversion of a member (`false` removes it): `type` names the conversion type, which must be one the backend offers for the InfoProvider of the query. A type that defines its target takes nothing else; a type that leaves the target open needs `target` (a fixed currency or unit) or `target_variable` (a variable on `0CURRENCY` or `0UNIT`). Variables a type is defined with — target, exchange rate type, date — are embedded in the query with it, and variables no conversion refers to any more are removed. `bw_get_query` shows the conversion on the member. Formula members accept a recursive operator/operand tree covering the full BW operator catalog (basic, percentage, data, mathematical, trigonometric, and boolean operators plus ternary `IF`, `LEAF`, and `SCAL` / `VECT` on a constant); operator codes are case-insensitive and their operand counts are validated before saving. An operand can be a formula variable (`{ "type": "variable", "variable_name": "..." }`); it is embedded in the query on save, and a characteristic variable is refused. Exception aggregation is refused on a selection member — a basic key figure or a CKF/RKF reference — because the backend drops it there without an error on a classic release and on BW/4HANA alike; set it on the CKF itself instead. An aggregation type outside the sixteen literals of the aggregation domain is refused too, rather than being stored as standard aggregation.

A member restriction takes the same forms as the query filter: a value with an `operator` (`Equal`, `GreaterEqual`, `GreaterThan`, `LessEqual`, `LessThan`, `ContainsPattern`), an interval, an exclusion, an interval whose bounds come from variables (`variable`, `offset`, `high_variable`, `high_offset`), and `variables` — one or more variables on the characteristic, each with an optional `operator`, `offset` and `exclude`, for example the month before the one entered. The variables are embedded in the query on save.

A member restriction can name a `hierarchy`: its values are then nodes of that hierarchy, and `node_variable` restricts by a hierarchy node variable, which is embedded in the query on save. `set_member_restrictions` replaces or removes the restriction of an existing member on one characteristic and keeps its key figure. `switch_hierarchy` moves every node restriction of the structure — fixed nodes and node variables alike — from `from_hierarchy` to `to_hierarchy` in one save, with `node_map` for nodes named differently in the new hierarchy; given a member, only that member is switched. Hierarchies and nodes are checked before the save. A node is a text node, given by its name, or a characteristic value in the tree, given by its external or internal key. `node_type` on the value says what is meant: `"text"` for a text node, `"subtree"` for a characteristic value with all nodes below it, `"value"` for the value alone. It is needed where a name fits more than one of them, which includes every characteristic value with nodes below it; without it such a name is refused with the candidates listed. `switch_hierarchy` takes the key of each node from the new hierarchy and keeps its kind where the new hierarchy has the name as that kind; a node the new hierarchy has only as another kind changes its kind, a lost subtree included, and the result lists it in `node_kind_changed` with a warning. `hierarchy_version` and `hierarchy_date` (a key date, `YYYYMMDD` or `YYYY-MM-DD`) fix the version and key date a restriction reads its hierarchy in; without them it follows the query. A hierarchy that is valid for a period only is found only with a key date in that period. On `switch_hierarchy` the two set the version and key date of the switched restrictions, which otherwise keep theirs. `bw_get_query` shows a fixed version and key date next to the hierarchy. `structure: "characteristics"` addresses the second structure of a query, the one without key figures. `add_structure` creates it in `structure_target` (rows or columns), at `position` among the characteristics and the key figure structure already there, with an optional `description`; BW does not save an empty structure, so it has to be followed by at least one `add_selection` in the same call. `add_selection` adds a member there and `add_formula` a formula — a delta or a percentage between two selections, for example — both at an optional `position`; a formula there computes with members of that structure, constants and formula variables, and an operand naming a key figure or a CKF/RKF is refused. Removing, hiding, restricting and reordering members work as in the key figure structure. Restricting one characteristic in both structures is refused, as in the modeling tools. Accepts an optional `transport` request number.

### `bw_update_query_settings`
Edit query properties (settings): description, zero suppression with its mode (`zero_suppression_mode`: `forResultsOnly` or `forAllValues`), the key date, remote access, result position, sign and zero presentation, universal display hierarchy, document links, release as InfoProvider, the planning switches (`planning_input_mode`, `planning_new_lines`, `planning_read_posted`), the order of the variables on the variable screen (`variable_order`) and the runtime properties (`runtime_properties`). A runtime property set on the query overrides what the InfoProvider gives it: `read_mode`, `cache_mode`, `cache_usage_mode`, `integrity_profile`, `hana_operations`, `olap_effort`, `optimization_mode` with `optimization_periods`, `high_precision`, `no_parallel_processing` and the others the system offers. A value sets the override, `null` removes it, and an empty object lists every property with its values, their meaning and the default without saving. The values are checked against the rules the system serves for the query, including how one property narrows another; `bw_get_query` shows the overrides with their meaning. `key_date` sets the key date to the system date (`"system"`) or a fixed date (`YYYYMMDD` or `YYYY-MM-DD`); `key_date_variable` names a single value variable on 0CALDAY instead, which is embedded in the query, and the variable used before is taken out when nothing else uses it. `rfc_enabled`, `easy_query`, `odata_support` and `hana_view` are the remote access switches; switching OData on starts the generation of the gateway service. The backend drops a switch it cannot honour and still reports the query as consistent — an SAP HANA view on a provider without one, for example, or an Easy Query on BW/4HANA — and a refused SAP HANA view takes the other switches of the same call with it. The tool reads the query back and lists such switches in `not_applied`. Accepts an optional `transport` request number.

### `bw_update_query_characteristic`
Set the per-characteristic display and access properties of the rows, columns, and free-characteristics areas — display of result rows, display as key/text (with short/medium/long text), access type for result values (`access_type`), filter value selection while the query runs (`filter_value_selection`), refresh of the variables (`refresh_variables`), value help in new lines of an input-ready query (`new_lines_value_help`), sorting, cumulation, display level, the hierarchy assignment with its display options (expand-to-level, child node position, postable node values, single-child suppression, hierarchy sorting), and the display attributes. The hierarchy takes a fixed name, version and key date, or variables for them: `name_variable` a hierarchy variable on the characteristic, `version_variable` a variable on 0HIER_VERS, `valid_to_variable` one on 0CALDAY or 0DATE. The variables are embedded in the query and leave it again once nothing refers to them; `valid_to: ""` follows the key date of the query. A hierarchy needs a characteristic that has hierarchies, and version and key date exist only where its hierarchies are version- or time-dependent — anything else is refused before the save. `bw_get_query` shows the hierarchy and the explicit access settings under the characteristic. `attributes` lists the display attributes shown next to the characteristic, in their order, each with an optional `display_as`, `text_type` and `hidden`; it replaces the list, so an attribute not named is taken out and `[]` clears it, while an attribute that stays keeps its settings unless new ones are given. The names are checked against the attributes of the InfoObject. `bw_get_query` shows the display attributes under the characteristic. Pass `"*"` as `infoobject` to apply one set of properties to every characteristic in the layout; every property also accepts `"default"` to drop the explicit value. Accepts an optional `transport` request number.

### `bw_update_query_cells`
Manage the cell definitions of a query with two structures, one on each axis — the level below the member tree, where a column that never carries data of its own gets its value per row from a formula. Add a reference cell at the intersection of a member of each structure (it makes the value there addressable), a formula cell at an intersection, a selection cell at an intersection (`add_selection_cell`, with its own `key_figure` and `restrictions` in place of what the two members select), or a help cell outside the grid: a formula cell such as a unit-free denominator, or a selection cell with its own key figure and restrictions, which take values with an operator, intervals and variables with an offset like a member restriction. `update_cell` changes a cell's formula, the key figure and restrictions of a selection cell, its description, decimals, scaling and `properties`: the display, calculation and planning properties of a structure member (`hidden`, `emphasize`, `sign_inversion`, `calculation`, `input_mode`, `disaggregation`, `currency_conversion`, `unit_conversion`, `technical_name`, on a formula cell `exception_aggregation`, on a selection cell `constant_selection`), which the `add_…` actions take as well. `duplicate_cell` copies a cell to another intersection (`to_row_member` / `to_column_member`) or as a help cell (`as_help_cell`). `remove_cell` removes it and is refused while another cell's formula still references it. Members and cells are addressed by description or id, the two members of an intersection in either order — the tool works out which structure each belongs to. A cell formula references cells only and uses the operator catalog of `bw_update_query_key_figures`; an operand naming an intersection (`row_member` / `column_member`) that has no cell yet gets its reference cell created in the same save. Where a member of one structure meets a member of the other, both can carry a setting for the same property, and a cell a third; the query keeps one priority list per property and the highest entry wins. A property set on a cell or on a structure member moves it to the top of the list, and one set back to the default takes it out, as in the modeling tools. `prioritize` changes the order on purpose: it moves the given `members` and/or `cells` to the top of the list of one `property` (`decimals`, `scaling`, `sign_inversion`, `emphasize`, `formula_collision`, `single_values_as`, `cumulation`, `result_as`, `input_mode`, `disaggregation`, `currency_conversion`, `unit_conversion`, `conversion_target`) or of all of them, and with `reset_cells` sets that property of the grid cells on those members back to the default. All operations are applied in one save; accepts an optional `transport` request number.

### `bw_update_query_exceptions`
Manage the exceptions of a query — the alert levels that colour data cells. `add_exception` takes a description and thresholds, each an alert level (`Good1`–`Good3`, `Critical1`–`Critical3`, `Bad1`–`Bad3`), an operator (`Equal`, `NotEqualTo`, `LessThan`, `LessEqual`, `GreaterThan`, `GreaterEqual`, `Between`, `NotBetween`) and a value or a formula variable, which is embedded in the query on save. `defined_on` names the members the exception is evaluated on, at most one per structure; a structure without a member there is evaluated on all its elements, so a delta column of the characteristic structure with all key figures needs one exception. `display_on` names the members whose cells show the alert; otherwise it is the evaluated cell, or all elements with `display_all_elements`. `active`, `evaluate_before_calculations` and `affects_data_cells` default to true. `for_each_member` creates the same exception once per listed member, for the case of one exception per key figure. `cell_restrictions` narrow the exception per characteristic of the query, one entry per characteristic: `Everything`, `TotalsOnly` (result rows only), `EverythingExceptTotals`, `FixedValue` (the cells of one characteristic value, given as `value` or as a characteristic value `variable` on that characteristic) or `Level` (one hierarchy level, a whole number). The characteristic must be in the rows, columns or free characteristics; a fixed value is checked against the InfoProvider. `other_characteristics` sets how the characteristics without a restriction count — `Everything` (default) or `TotalsOnly` — and `characteristic_cells` shows the alert in the characteristic cells of `Rows`, `Columns` or `RowsAndColumns` as well (`false` switches it off). `update_exception` changes only what it is given; thresholds and cell restrictions each replace their whole list, and an empty `cell_restrictions` removes them. `duplicate_exception` appends a copy of an exception, named with `description` or the original text plus " (copy)". `remove_exception` removes an exception and a variable nothing else uses. Members and exceptions are addressed by description or id; `bw_get_query` lists the exceptions with their thresholds, the members they are evaluated and shown on, and their cell restrictions. All operations are applied in one save; accepts an optional `transport` request number.

### `bw_update_query_conditions`
Manage the conditions of a query — a condition keeps only the rows or columns whose key figure values meet its parameters, such as the ten largest customers or everything above a threshold. `add_condition` takes a description and parameters, each naming the structure member it looks at (`members`, one per structure, so two in a query with two structures), an operator and a value or a formula variable, which is embedded in the query on save. The operators are the comparisons `Equal`, `NotEqualTo`, `LessThan`, `GreaterThan`, `LessEqual`, `GreaterEqual`, `Between` and `NotBetween` (the last two with `to_value` or `to_variable`) and the rankings `TopN`, `BottomN`, `Top%`, `Bottom%`, `TopSUM` and `BottomSUM`. `assignment` says which characteristics the condition applies to: every characteristic of the drilldown independently (`allIndependently`, the default), the most detailed one along the rows or the columns (`mostDetailedAlongRows`, `mostDetailedAlongColumns`), or the ones listed in `characteristics`, which must be in the rows or columns and set the assignment to `individual`. `active` defaults to true; `ignore_nulls` leaves rows without a value out of the evaluation and is on for a new condition. `update_condition` changes only what it is given; parameters replace the whole list. `remove_condition` removes a condition and a variable nothing else uses. Members and conditions are addressed by description or id; `bw_get_query` lists the conditions with their parameters and the characteristics they apply to. All operations are applied in one save; accepts an optional `transport` request number.

### `bw_create_variable`
Create a characteristic variable. Processing type: `UserEntry`, `CustomerExit`, `Authorization` or `ReplacementPath`. Represents a characteristic value, a hierarchy or hierarchy nodes; selection as `Interval`, `SingleValue`, `SeveralSingleValues` or `SelectionOption`. Entry requirement, ready-for-input and reusability are parameters, so a variable filled only by the exit can be kept off the selection screen. `default_values` sets the values a characteristic value variable proposes on the variable screen; what fits follows the selection: one value, one interval (`value` and `high`), several values, or for a selection option any mix of values with an `operator`, intervals and exclusions. A value is given as the characteristic displays it, a calendar month as `01.2024`: the backend stores a value it cannot read as something else without a message, so the tool reads the variable back and reports the stored values in `default_values_stored` where they differ. Replacement path is limited to the current-member variant — replacement from a query result is not supported.

With `variable_type: "Formula"` it creates a formula variable instead: a number filled by `UserEntry` or `CustomerExit`, used as an operand in query formulas and CKFs. It takes no characteristic but a `dimension` (`Number`, `Amount`, `Quantity`, `Price`, `Quota`, `Date`, `Time`), an optional `default_value`, a `unit` (required for `Quantity`), a `currency` (required for `Amount`) or either for `Price` — without the unit or currency BW saves the variable as consistent, but no query computing with it can be generated. BW reads a default value in the logon user's decimal notation, where "2.5" can become 25; the tool reads that notation and converts, so a fractional default needs read access to it (ADT DataPreview), while a whole number always works.

With `variable_type: "Text"` it creates a text variable: a single value of up to 60 characters, written as `&NAME&` into the description of a query or a structure member and replaced at runtime. By replacement path — the default when `iobj_name` is given — it shows the value of that characteristic: `replacement_type` picks the key (default), the external key or the text (`Name`), `replacement_interval` the lower bound (default), the upper bound or the difference of a range, and `offset_start` / `offset_length` cut out part of it; `replacement_variable` reads the value from a characteristic value variable on the same characteristic instead of from the characteristic itself. Such a variable is never ready for input: BW saves it as consistent, but no query using it can be generated. Filled by `CustomerExit` or `UserEntry`, it takes no characteristic. A characteristic value variable with `processing_type: "ReplacementPath"` and a `replacement_variable` takes its value from that variable, which can sit on another characteristic; the same four parameters pick what is taken, so the first characters of one variable's value can fill another. It represents a single value, is not ready for input and takes no default values. A formula variable with `processing_type: "ReplacementPath"` reads its number from the characteristic in `iobj_name` as the query drills down by it: the key of the characteristic, or the attribute named in `replacement_attribute`, which is checked against the attributes of the characteristic. `replacement_interval`, `offset_start` and `offset_length` apply here too, so the year can be cut out of a calendar month. Such a variable is not ready for input and takes no default value; in a query formula it is used like any other formula variable. Every tool that saves a query, a reusable CKF, RKF or structure binds the text variables its descriptions name: BW replaces one only when the description also lists the variable and the query carries a copy of it, and otherwise shows `&NAME&` literally. A pair of ampersands that names no text variable is left as it is.

A hierarchy variable takes `default_hierarchy`, the hierarchy proposed on the variable screen; a hierarchy node variable takes `default_node` (`hierarchy`, `node`, and `node_type` `"text"` or `"value"` where a text node and a characteristic value share the name). Hierarchy and node are checked against the hierarchies of the characteristic before anything is written, because the backend stores any name. `bw_update_variable` takes the same two parameters, with `null` to remove the default, and `bw_get_variable` shows them. Not available on a classic release, where the hierarchies cannot be read to check against.

### `bw_get_variable` _(Read only)_
Read a variable — reference characteristic, description, variable type, processing type, selection type, entry requirement, ready-for-input, reusability, UID, package and InfoArea; for a characteristic value variable its default values, in the shape `default_values` takes; for a formula variable also its dimension, default value, unit and currency; for a text variable by replacement path what it shows, which bound, the offsets and the variable it reads from. The tool to reach for after `bw_create_variable`: the modelling API accepts an enum literal it does not know, stores its default and still reports the object as consistent, so the create alone says nothing about what is in the system. Reading the variable through its query does not answer this either — a query resolves the technical name of a variable reference, never its definition. `format: "raw"` returns the unmodified XML.

### `bw_update_variable`
Change a variable in place — description, ready-for-input, entry requirement, selection type and processing type; on a formula variable also the default value (`null` removes it), unit and currency, checked against its dimension; on a characteristic value variable the `default_values`, which replace the current ones (`null` or `[]` removes them) and are read back as in `bw_create_variable`. A change of the selection type is refused while the default values do not fit the new one. A text variable by replacement path stays one and is never made ready for input, and it always represents a single value. The UID stays the same, so references from queries, CKFs and structures survive; the alternative before was delete and recreate, which BW refuses once the variable is referenced, and deleting a query leaves its reusable components behind. The reference characteristic and the variable type are rejected rather than sent: BW accepts such a write, reports it as consistent and keeps the old value. Switching the processing type to `ReplacementPath` writes the current-member block with it, and switching away clears it.

### `bw_get_ckf` _(Read only)_
Read a global Calculated Key Figure — formula recursively resolved to a human-readable string and as a tree, the CKF's exception aggregation (`null` for standard aggregation) in the shape `bw_create_ckf` and `bw_update_ckf` take back, metadata (package, InfoArea, author), and full dependency graph of all referenced sub-components.

### `bw_get_rkf` _(Read only)_
Read a global Restricted Key Figure — base measure, all characteristic restriction groups (field and value), and metadata.

### `bw_get_structure` _(Read only)_
Read a global Structure — all members with type (Formula/Selection), referenced components, characteristic filters, optional child members, and metadata.

### `bw_create_rkf`
Create one reusable Restricted Key Figure (TLOGO ELEM) on an InfoProvider from a base key figure plus one or more characteristic restrictions. Built for mass creation (one RKF per call); each restriction value is validated against the InfoProvider and mapped to its internal key before the write, and the RKF is written consistent (no separate activation step). Supports `Equal` / `Between` / `LessThan` / `GreaterThan` / `LessEqual` / `GreaterEqual` / `Contains` operators and exclusions, an optional InfoArea, and a transport request for transportable packages. The base can be another reusable key figure (`base_component`) in place of a basic one; a restriction in the `infoobject` form also takes variables, hierarchy nodes (`hierarchy`, checked against the hierarchy beforehand) and a hierarchy node variable, and `constant_selection` keeps it when the query is filtered by the characteristic. `properties` sets display and planning properties as on a structure member, `folder` files the key figure under an existing folder.

### `bw_update_rkf`
Change a reusable Restricted Key Figure in place — description, base key figure and/or restrictions. The UID stays the same, so references from CKFs, structures and queries survive; the alternative before was delete and recreate, which BW refuses once the RKF is referenced anywhere. Restriction values are validated against the InfoProvider and mapped to their internal key before the write, as with `bw_create_rkf`. `base_component`, restrictions with variables or hierarchy nodes, `constant_selection`, `properties` and `folder` work as there; the restrictions passed replace the existing ones, and an empty `folder` takes the key figure out of its folder.

### `bw_create_ckf`
Create a reusable Calculated Key Figure (TLOGO ELEM) on an InfoProvider. The formula is passed as an operator/operand tree in the same node syntax `bw_update_query_key_figures` uses for `add_formula`, so a tree read back from `bw_get_ckf` (field `formula_tree`) can be written again unchanged — which is what makes copying a definition between systems possible. `exception_aggregation` sets the CKF's own exception aggregation — type, one to five reference characteristics, optionally `exclude`. That is what a weighted average needs: a helper CKF "unit value × quantity" summed over the finest characteristic, divided by the quantity. A formula variable is an operand like any other (`{ "type": "variable", "variable_name": "..." }`), also in `bw_update_ckf`, and `bw_get_ckf` names it in the formula, the tree and the dependencies. Records to a transport when package and transport request are given.

### `bw_update_ckf`
Change a reusable Calculated Key Figure. Two call forms: pass `formula` to replace the whole expression, or `operations` for targeted edits that leave the rest untouched — the usual case being "add another summand to a sum" without having to know or rebuild what is already there. All operations are applied to one document and written in a single save. `exception_aggregation` sets or, with `false`, resets the CKF's exception aggregation independently of the formula. `properties` (decimals, scaling, sign inversion, hiding, conversions) and `folder` are set here and on `bw_create_ckf`.

### `bw_get_key_figure_folders` _(Read only)_
Read the folders the reusable key figures of an InfoProvider are filed under — separately for restricted and for calculated key figures: the folders with their nesting, and the key figures in every folder and outside of any.

### `bw_update_key_figure_folders`
Create, rename, move or delete those folders. `operations` are applied in order and stored together: `create` (with `kind` "rkf" or "ckf", or a `parent` folder that decides it), `update` (`new_name`, `description`, `parent`; an empty `parent` is the top level) and `delete`, which moves the folder's key figures and subfolders one level up. A folder name has at most 30 characters, is stored in upper case and is unique across both kinds. A key figure is filed under a folder with `folder` on `bw_create_rkf` / `bw_update_rkf` / `bw_create_ckf` / `bw_update_ckf`; that folder has to exist.

### `bw_create_structure`
Create a reusable key figure structure on an InfoProvider — the object reporting queries embed as an axis, so that one definition drives all of them. Members reference a reusable CKF or RKF or a basic key figure, and can carry their own text.

### `bw_update_structure`
Change a reusable structure: add, remove, re-configure or move members. The change reaches every query that embeds the structure, which is the point of the object and the reason this goes at the structure rather than through one query that happens to use it. All operations are applied to one document and written in a single save. `set_member_properties` moves a member with `position` (among its siblings) and `parent` (another member, or `""` for the top level), with or without `properties`; every move is read back after the save. A call that leaves the structure as it was is not saved, so it adds nothing to the transport request.

### `bw_copy_query_component`
Save a reusable query component under a new name: a restricted key figure, a calculated key figure, a structure, a variable or a filter (`type`). The copy is a component of its own on the same InfoProvider with the same definition — restrictions, formula, members, default values, display settings, folder and InfoArea. Variables and key figures the source refers to are referred to by the copy as well, they are not copied. `description` sets the text of the copy; without it the copy keeps the text of the source. `package` and `transport_request` work as on creation. A query is copied with `bw_create_query` and `copy_from`.

### `bw_generate_query`
Generate the runtime object of a query again, as "Generate Query" does in the modeling tools. The definition stays as it is; the result is the message of the system. Not offered on a classic release, which has no generation service.

---

## BW Query — data & roles

### `bw_query_data` _(Read only)_
Execute a BEx Query or preview data from an InfoProvider (aDSO, CompositeProvider) via the BICS reporting endpoint. Returns a formatted result table with hierarchy indentation.

Parameters: `comp_id` (query or provider name), `is_provider` (set `true` for direct aDSO/HCPR access), `state` (axis placement — ROWS/COLUMNS/FREE — and per-characteristic filters supporting EQ/BT/GT/LT/GE/LE, include/exclude, external key, internal GUID key, and hierarchy-node filters), `variables` (fill query variables; name and id must be copied verbatim from the GET response), `from_row`/`to_row` (pagination), `drill_operations` (expand or collapse hierarchy and structure nodes by 1-based tuple index: `drill_state=3` expands, `drill_state=2` collapses), `with_statistics` (see below), `format` (`text` default — formatted table; `raw` — XML).

A hierarchy node is filtered with `nodeId: 1` and the node name as `lowInt`; a text node also needs `nodeType: "0HIER_NODE"`. The node must belong to the display hierarchy of the query (`bw_get_query` shows it, `bw_get_hierarchy` its nodes); a hierarchy in the state is not applied. The text answer lists under `Not applied` what BW answered differently from the request without an error — an excluded node it applied as included, a different hierarchy, a filter value missing from the effective selection, a characteristic on another axis.

Rows and columns show exactly what the state lists there, in the order given; everything else drops out, the key figure structure too, which leaves no data. List the complete layout wanted on ROWS and COLUMNS, structures included; characteristics staying on FREE need not be listed.

BICS reports no total row count, so the text answer reads one row beyond the page and says whether the result continues (`More rows: yes — continue with from_row=…`) or ends.

With `with_statistics: true` the answer ends with the timing of the call (server total, BW HTTP request, rendering, request and response size) and the BW statistics of its navigation step: BW runtime by layer (OLAP processor, cache, authorizations, data manager and database, input help, planning, transfer to the front end, BICS provider, MDX and OLAP BAPI, remote function calls, front end and application), the top events, records read and transferred, the effective "Operations in SAP HANA" setting, and with one step in the window the split of the HTTP time into BW runtime and transfer. It needs statistics switched on for the query or provider (transaction RSDDSTAT) and ADT DataPreview access.

Always call `bw_get_query` or `bw_get_adso` first to discover the axis layout and characteristic IDs, and call `bw_get_filter_values` before setting any filter or variable value.

### `bw_query_statistics` _(Read only)_
Read the BW query statistics (RSDDSTAT) of any frontend — what RSRT statistics and ST03 show, without SAP GUI. With `query_name` or `provider` (a direct provider call is recorded under "$" or, from other front ends, "$!1" plus its name; both are read): the executions in a time window (`from` / `to`, or the last `hours`, default 24) with their count, the last one and its user, the executions per user, and min, median, p90 and max runtime — over the latest 5,000 when there are more, which the answer says — plus the breakdown of the `slowest` ones across the whole window (default 3). With `step_uid`: one navigation step in full, by layer and event, with records read and transferred, the "Operations in SAP HANA" setting and, at a statistics level that records it, the data manager time per provider. The tables are read through ADT DataPreview, so statistics must be switched on for the object and the user needs DataPreview access; it works on classic releases too.

### `bw_list_afo_workbooks` _(Read only)_
List the Analysis for Office workbooks stored in BW together with the where-used list BW keeps for them, without downloading a workbook. Per workbook: name, text (logon language, then English), document and file type, last change (user and UTC time), the data sources by alias — a query by its name, or an aggregation level or provider used directly — the planning functions and planning sequences, and every role menu the workbook is placed in, with the folder path. `used_object` answers "which workbooks use this query / planning function / planning sequence / aggregation level?"; `role` answers "which workbooks are in the menu of this role?" — it matches the role name in full (with `*` as wildcard) or a term in the role description, since menu roles are often named by a code. It covers the role menu only, not which workbooks a role is authorized to open. `name` (exact or a pattern with `*`), `user` and `changed_from` / `changed_to` narrow the list further. Reading the role menus needs DataPreview access to the role tables; without it the list comes without them and says so, and a `role` filter fails. Newest first; `max_results` (default 100) limits what is shown, the total is always reported. Workbooks kept only on a file share are not stored in BW and do not appear. Read through ADT DataPreview, so the user needs DataPreview access; works on classic releases and BW/4HANA alike.

### `bw_get_afo_workbook` _(Read only)_
Fetch one Analysis for Office workbook stored in BW, the way Analysis for Office opens it, without setting or checking the edit lock. The answer gives the workbook's text, document and file type, size, owner, last change, what the calling user may do with it (display, change, create, delete, execute — as BW reports it), its where-used list and its role menus (the same as `bw_list_afo_workbooks`; when the metadata tables cannot be read, the file still comes back and the answer says the list is missing). `save_path` writes the file: an existing directory, or a path ending in a slash, gets the workbook name and file type; a file name without an extension gets the file type; an existing file is replaced only with `overwrite: true`. It works only when the server runs locally — a hosted server would write to its own disk, so it refuses. `include_content` returns the file as base64 instead. BW checks the caller's authorization for the workbook; an unknown workbook and one the user may not open are answered alike. The file is fetched over the SOAP RFC service, so `/sap/bc/soap/rfc` must be active (transaction SICF) and the user needs `S_RFC` for `RSAO_BICS_OPEN`; behind the SAP Cloud Connector the path must also be exposed. When it is not reachable, the answer says exactly that. To see crosstabs, formulas and macros, read the saved file with an Analysis for Office workbook reader.

### `bw_save_afo_workbook`
Save an Analysis for Office workbook to BW the way Analysis for Office does, and optionally place it in a role menu — the counterpart of `bw_get_afo_workbook`, for a workbook fetched, changed and saved back. The file comes from `file_path` (local server only) or `content_base64`. If a workbook of that `name` exists, nothing is saved and the answer says so; `overwrite: true` replaces it — pass it only after the user confirmed. `description` (at most 60 characters) is required for a new workbook; an existing one keeps its text when it is omitted. The where-used list BW keeps is built from the workbook itself, as Analysis for Office builds it: queries (by element UID), planning functions, planning sequences and the BPC environment and model. A data source or planning object of another kind — an aggregation level used directly, for instance — stops the save rather than leaving BW with an incomplete list. With `role` the workbook is added to that role menu, at the top level or in the `folder` given as a path ("Planning/Prices"); role and folder are checked before anything is saved, and a workbook already in that folder gets no second entry. BW checks the caller's authorization for the workbook and the role, and refuses while another user has the workbook open for editing. The edit lock the save takes is released right after it, and the answer warns if it is still held. The answer ends with the where-used list and role menus as BW now records them. Needs the SOAP RFC service `/sap/bc/soap/rfc` and `S_RFC` for `RSAO_BICS_SAVE`, `RSAO_BICS_CLOSE`, `RSOBJS_GET_NODES`, `RSOBJS_ALTER_NODE_REFS` and `ENQUEUE_READ`. Only Excel workbooks are supported.

### `bw_get_filter_values` _(Read only)_
Look up valid values for a characteristic — required before setting any filter or variable. Returns `CHAVL_EXT` (use for state filters) and `CHAVL_INT` (use for variable inputs); formats differ for date-type characteristics. Supports wildcard search (`*` for all values, prefix match e.g. `2022*`). Optionally scope results to a specific InfoProvider.

### `bw_get_roles` _(Read only)_
Read the complete BW role hierarchy as displayed in the Eclipse BWMT "Publish to Role" dialog. Returns all ROLE and FOLDER nodes with technical names, descriptions, and nodeids. Optional `role_filter` parameter limits output to roles whose name starts with the given prefix (e.g. `"BW:"`).

### `bw_get_role_queries` _(Read only)_
List all BW Queries published in the role hierarchy, grouped by role and folder. Only `SAP_BW_QUERY` objects are returned — PFCG menu entries of other types (e.g. AFO workbooks added as transactions) are not included. Optional `role_name` to scope to a specific role.

### `bw_get_query_roles` _(Read only)_
Return all roles and folders where a specific BW Query is currently published. Returns a clear "not published" message if the query has no role assignments.

### `bw_check_query_component` _(Read only)_
Check the stored definition of a query component — a query, a reusable structure, a filter, a restricted or calculated key figure, a variable — as the modeling tools do in expert mode. `component_name` names it, `version` the object version (`M` by default, `A`, or `B` for the backup version). The answer lists the reusable components it uses, the size of its definition, elements that are referenced but not stored, inconsistent entries (an orphaned cross reference, a formula step without its first or second operand) with whether they can be repaired automatically, and the messages of the check. It also says whether the component is linked with copies on other InfoProviders, which a change to it affects. The check changes nothing. Offered where the system publishes the service, which BW/4HANA does and SAP BW 7.5 does not. The tools that change a query or a reusable component add a note to their answer when the changed object has linked copies.

### `bw_set_query_roles`
Publish or remove a BW Query from a role or folder. Parameters: `query_name`, `action` (`"add"` or `"remove"`), `target_type` (`"role"` or `"folder"`), `target_name` (role name attribute for role-level, folder txt for folder-level), `parent_role_name` (required when `target_type="folder"`). For add operations, the full role subtree is fetched automatically from `bw_get_roles` — no manual lookup needed.

---

## Integrated Planning

### `bw_get_aggregation_level` _(Read only)_
Read an Aggregation Level (ALVL) — the planning-enabled view on an aDSO or CompositeProvider used by Integrated Planning / embedded BPC. Returns the underlying InfoProvider and the element list split into characteristics (type, length, conversion routine, base InfoObject, compounding, dimension group) and key figures (aggregation behavior, semantics, and the unit/currency reference). `format: "raw"` returns the unmodified XML.

### `bw_create_aggregation_level`
Create an aggregation level (ALVL) on a planning-enabled aDSO or CompositeProvider, either over all its fields or a chosen subset. Needs at least one characteristic and one key figure. Activate with `bw_activate`, object type `alvl` and an empty `lock_handle`.

### `bw_update_aggregation_level`
Change the field selection of an existing aggregation level.

### `bw_get_planning_properties` _(Read only)_
Read the Planning Properties (PLCR) of a plan-enabled InfoProvider — key-date mode, the maximum number of characteristic combinations, the save strategy (planning sequence plus delta-read flag), the characteristic relationships (type, exit class, whether they derive or only check, source and target characteristics) and the data slices (type, active or not, exit class, selection). The data slices come from the metadata tables through ADT DataPreview, because their REST resource reports neither the selection nor whether a slice is active. The PLCR shares its technical name with the provider it belongs to. If the backend fails to build the resource (seen for providers with an exit data slice), the tool reads the same settings from the metadata tables and says so. `format: "raw"` returns the unmodified XML.

### `bw_get_planning_sequence` _(Read only)_
Read a Planning Sequence (PLSQ) — the ordered list of planning steps, each with its kind (a planning function, or manual input: an input template that only opens its filter), aggregation level, planning function and filter name. `format: "raw"` returns the unmodified XML.

### `bw_create_planning_sequence`
Create a planning sequence with its steps in execution order: a planning function with the filter that selects its data, or an input template that only opens a filter for manual input. The InfoArea defaults to that of the aggregation level of the first step, the package to `$TMP`. Saved active. A sequence cannot be executed through the REST API — the modeling tools open the embedded SAP GUI for that.

### `bw_update_planning_sequence`
Replace the steps of a planning sequence with the list given, in that order, and/or change its description. To add, remove or move one step, read the sequence with `bw_get_planning_sequence` and pass the whole new list.

### `bw_get_planning_filter` _(Read only)_
Read a planning filter — the selection a planning sequence step or an input template works on — or another reusable filter: its provider, the restriction per characteristic (fixed values, ranges, exclusions, variables) and the variables it uses with their type, processing and input settings. A sequence step names its filter. `format: "raw"` returns the unmodified XML.

### `bw_get_planning_function` _(Read only)_
Read a Planning Function (PLSE) — a planning operation (formula/FOX, copy, delete, repost, distribution, currency translation, custom exit, …) tied to an aggregation level. Returns the function type, aggregation level, documentation, the characteristic usage list, and the full parameter tree; for FORMULA functions the FOX code is surfaced as source. The **block characteristics** are listed separately: every characteristic that is not to be changed. The function runs once per combination of their values, so records that differ in one of them never reach it in the same call — a custom exit that is meant to combine such records sees each of them alone. Table parameters show the key figure of each row next to the values. The answer ends with the **function type**: the class that runs it, whether it uses reference data and processes empty records, and every parameter the type takes with its InfoObject, default and whether variables are allowed — what a new function of that type can be given. `format: "raw"` returns the unmodified XML.

### `bw_update_planning_function`
Change a Planning Function: the characteristic usage (`FIELDS_TO_BE_CHANGED`, `FIELD_FOR_CONDITIONS`, `NONE`), the conditions, the parameters and the description. Only what is passed changes. A condition is given per characteristic and its constraints replace the existing ones (operators `Equal`, `NotEqual`, `Between`, `NotBetween`, `Less`, `LessEqual`, `Greater`, `GreaterEqual`, optionally `exclude`); without constraints it is removed. A parameter is named as in the parameter tree — by its path (`STRUCTURE/FIELD`) or, where unambiguous, its own name — and takes what its kind needs: a value parameter a constant or a variable; a key figure selection (`KYFSEL`) `key_figures`, named or `["*"]` for all; a key figure parameter (a reference key figure, the key figure of a value row) `key_figures` with exactly one; a data selection (the from and to selections of a copy, repost or distribution, a reference selection) `selection`, a restriction per characteristic in the same form as a condition. In a table parameter row n of every field belongs together: pass the row to set, and the row after the last one to add a row. The FOX code of a FORMULA function is the value of its `FLINE` parameter. Values are given in external format, as typed in the modeling tools (a month as `MM.YYYY`); characteristic values are checked against master data, and an unknown one is reported as an invalid format. Characteristics of a level on a CompositeProvider are accepted with or without the provider prefix. The function is saved straight to the active version; there is no activation step. The answer says whether anything was saved: an invalid value rejects the whole save, while a FOX syntax error is reported as an error and the function is stored with it. Verified on BW/4HANA with copy (also without zeros), delete, repost, distribution by key and by reference data, set values, revaluation, formula, currency and unit translation, forecasting and the characteristic-relationship and DataStore variants. Which characteristics a function may change depends on its type and the level — a forecast only its time characteristic; asking for another is refused with the ones that are allowed.

### `bw_create_planning_function`
Create a Planning Function of a given type (`0RSPL_FORMULA`, `0RSPL_COPY`, a custom type, …) on an aggregation level. The server sets up the parameters of the type and gives every characteristic the usage `NONE`; characteristic usage, conditions and parameter values can be passed in the same call and are applied right after. The InfoArea defaults to that of the aggregation level, the package to `$TMP`. Saved active.

### `bw_create_planning_filter`
Create a reusable filter with its restrictions in the same call: fixed values, ranges and exclusions per characteristic, and characteristic variables, which are embedded in the filter as the modeling tools do. With `aggregation_level` it is a planning filter; with `infoprovider` it is a filter on any other InfoProvider that the queries of that provider share (`bw_update_query_filter`, `use_reusable_filter`). On a level over a CompositeProvider the bare characteristic name is accepted for the prefixed field, also for the characteristic of a variable.

### `bw_update_planning_filter`
Change a planning filter or another reusable filter: set the values or the variable of a characteristic, replacing its current restriction, remove a restriction, or change the description. Restrictions not named stay as they are; a variable no longer used is dropped from the filter. A change BW reports as an error, such as a characteristic the provider does not have, is taken back, so the filter stays as it was.

---

## Business Process Flows

BPC Business Process Flows (BPF) of an embedded BPC environment, through the services the BPC web client uses. A template is stored in two parts: the template itself (header, identity dimensions, process owners, activities with their driving dimension) and, per activity and role, a workspace with the context bar and the actions a performer is offered. The tools read and write both. Every change works on the **draft**: a released template is read-only, so a change stops with that message unless `auto_new_version: true` asks the call to create the next version as a draft first. A new version copies every activity and workspace under new ids, so nothing is addressed by id — activities and actions are addressed by name or ordinal number — and every change answers with the draft as a fresh read returns it. The services answer HTTP 200 for failures too; the tools judge the answer by its body. Verified on BW/4HANA.

### `bw_list_bpf_templates` _(Read only)_
The templates of an `environment`: id, description, status (`A` released, `E` draft in editing), version, validity and who holds the lock. `format: "raw"` returns the JSON of the service, here and for every BPF read.

### `bw_list_bpf_template_versions` _(Read only)_
The versions of one template with status (`A` released — one per template, `I` earlier version, `E` draft in editing) and lock user.

### `bw_get_bpf_template` _(Read only)_
One template in full: header, identity dimensions, process owners, options, and the activities in the order of their ordinal with driving dimension and members. Per activity the actions of its workspace are resolved: type, name, target (workbook, query, or web application role / instance / alias), and for every variable or parameter whether it is filled **from the context**, has a **fixed value** (which one), or is **not prefilled**. Not prefilled — neither context nor a value — is what the web client stores right after the variables were fetched and none was set: the action looks complete and passes no context. Each such variable or parameter is listed again under `WARNINGS` at the end. Reads the released version by default; `version` or `draft: true` selects another, `resolve_actions: false` skips the workspaces.

### `bw_get_bpf_report_variables` _(Read only)_
The variables of an Analysis for Office workbook or a query (`object_type`) as an action can prefill them: per data source the variables with text, selection type, reference characteristic and whether they are mandatory. A variable can be filled from the workspace context only when its reference characteristic is an identity dimension or the driving dimension.

### `bw_list_bpf_web_applications` _(Read only)_
The web applications registered for BPC, which an action can open. With `role` and `instance` (or `alias`) the parameters of one: a parameter that refers to an InfoObject takes the context or a member, one without a reference takes a text. An application that is missing here is not registered in this system.

### `bw_create_bpf_template`
Create a template as a draft from `template_id` (at most 20 characters; a longer id is refused, because the service would cut it off), `description`, `identity_dimensions`, `owners` (and `owner_teams`) and the options `check_current_step_only` and `only_process_owner_reopen`.

### `bw_copy_bpf_template`
Copy `source_template_id` to a new `template_id`, as a draft, with its activities and workspaces.

### `bw_new_bpf_template_version`
Create the next version of a released template as a draft. The draft stays locked for the calling user until it is activated, deleted or unlocked; a draft left behind blocks everyone else.

### `bw_edit_bpf_template`
Take the draft into editing: locks it for the calling user.

### `bw_update_bpf_template`
Change the header of the draft: `description`, `identity_dimensions`, `owners`, `owner_teams`, the two options. Only what is passed changes; lists are replaced as a whole.

### `bw_validate_bpf_template`
Check the template as the web client does before activation. The answer carries the messages, the template and its warnings about what is not prefilled.

### `bw_activate_bpf_template`
Activate (release) the draft. The template is validated first, and a draft that fails the check is not sent to activation. A released version takes effect for **new** process instances only; the answer names the instances that stay on an earlier version. It also names the transport object, because the services record nothing on a request.

### `bw_unlock_bpf_template`
Release the lock on the draft.

### `bw_delete_bpf_template_draft`
Delete the draft with its workspaces. When the draft is the only version, the template itself is gone afterwards, and the answer says so. A template that has only released versions is not touched, and the answer names the report `RSBPCB_DELETE_BPF_TMPL`, the only way to delete a released template.

### `bw_add_bpf_template_to_transport`
Write the template to a transport request as `R3TR BBPF` — object name: the environment padded to 20 characters, then the template id — through the BW transport connection, with `transport` and `package`. The same mechanism as `bw_change_package`. It is not verified for this object type, and the transport connection reports success for a key it could not resolve as well: the answer says how to confirm the entry in the object list before the request is released. Workspaces travel with the template; the launchpad and the BPC registration of a web application do not.

### `bw_add_bpf_activity`
Add an activity — `name`, `instruction`, `position`, `driving_dimension` with `members` in internal format, `allow_reopen`, `require_review`, `open_criteria` — and create the workspace of its performer. The entries of a context bar cannot be built from nothing, so the workspace is built after an existing one: by default the workspace of an activity of the same template (one with the same driving dimension where there is one), or the one named with `pattern_template_id` and `pattern_activity`. Its context bar gets the identity dimensions plus the driving dimension, and it starts without actions. `open_criteria` is `A` (opens when all preceding activities are completed) or `M` (opens member by member, when the same member of the preceding activity is completed). `M` needs the driving dimension and the members of the preceding activity: where that does not hold, an explicit `M` is refused and the default falls back to `A`, which the answer names. Where no existing workspace has an entry for the driving dimension, the entry of the pattern's driving dimension is taken with the name exchanged, and the answer says so. The workspace is created first and the template saved after it; should the save fail, the answer names the workspace that is left without an activity.

### `bw_update_bpf_activity`
Change an activity, addressed by `activity` (name or ordinal): `new_name`, `instruction`, `driving_dimension` with `members`, `allow_reopen`, `require_review`, `open_criteria`. A new driving dimension is carried into the context bar of the activity's workspaces. `members` replaces a selection through a hierarchy or an attribute with the single values given, and the answer says so.

### `bw_remove_bpf_activity`
Remove an activity; the following ones move up. The service deletes its workspaces and their actions with it.

### `bw_move_bpf_activity`
Move an activity to `position` (1 = first).

### `bw_add_bpf_action`
Add an action to the workspace of an activity (`human_role`: the performer's by default). `action_type`:

- `open_workbook` / `open_query` — `workbook` or `query`, `merge_variables` (default true) and `variables`. The tool reads the variables of the object itself and builds the assignment: an entry `{name, source: "context"}` fills a variable from the workspace context, `{name, values: [{internal, external?, display?, compoundings?}]}` gives it fixed values. An unknown variable name is refused. `source: "context"` is refused with an explanation when the reference characteristic of the variable is neither an identity dimension of the template nor the driving dimension of the activity, because the context carries nothing else. Every variable that gets neither is reported in the answer, mandatory ones marked.
- `open_web_application` — `role` and `instance` (or `alias`) and `parameters`. The tool reads the registered entry and its parameters and builds the properties: `{name, source: "context"}` or `{name, member: {…}}` for a parameter that refers to an InfoObject, `{name, value}` for one that does not.
- `open_url` — `properties`, the name/value pairs as they are stored; this type has no convenience parameters.

`position` places the action (default: at the end). The layout of a variable group is taken from a workbook or query action already stored in the template; when there is none, the documented field names are used and the answer says so.

### `bw_update_bpf_action`
Change an action, addressed by `action` (name or ordinal): `new_name`, `description`, and the parameters of its type. A variable or parameter that is not named keeps its assignment. The type of an action cannot be changed.

### `bw_remove_bpf_action`
Remove an action from a workspace.

### `bw_move_bpf_action`
Move an action to `position` among the actions of its workspace.

### `bw_get_bpf_monitor` _(Read only)_
The process monitor of an environment: every process instance visible to the calling user, with template, version, status, context and owner.

### `bw_list_bpf_instances` _(Read only)_
The instances of a template, of all versions or of one `version`.

### `bw_get_bpf_instance` _(Read only)_
One instance: status (`IN` inactive, that is not started yet or suspended, `AC` active, `WF` waiting to be finalized, `FI` finalized, `SC` scheduled), context values, owner, template version, and its activity instances with ordinal, name, value of the driving dimension, status (`PE` pending, `OP` open, `SU` submitted to the reviewer, `CO` completed, `RO` reopened, `RJ` rejected, `DE` delayed because a preceding activity was reopened), performers, reviewers and id. An activity instance without a performer is named in a note: it is in nobody's to-do list and cannot be completed. So is a submitted one without a reviewer. There is one activity instance per activity and value of the driving dimension. An instance stays on the template version it was created with; when that is not the released one, the answer says so.

### `bw_list_bpf_todo` _(Read only)_
The to-do list of the calling user: the instances with something to do, or with `instance_id` the activities of that instance.

### `bw_list_bpf_reopen_activities` _(Read only)_
The activities of an instance that can be reopened.

### `bw_create_bpf_instance`
Create an instance of a template with `context` — one `{dimension, member}` per identity dimension, the member in internal format (the composed key for a compounded characteristic) — and `owners`. An instance is created on the released version of the template; `template_version` naming another one is refused. A missing context value, or one for a dimension that is not an identity dimension, is refused before anything is created. `performers`, `performer_teams`, `reviewers` and `reviewer_teams` are assigned to every activity instance right after creating, as the second step of the creation dialog of the web client does; without them the instance has no performers, unless the template supplies them. `start: true` starts the instance in the same call. When a step after the creation fails, the error names the instance that exists.

### `bw_start_bpf_instance`, `bw_suspend_bpf_instance`, `bw_resume_bpf_instance`, `bw_reset_bpf_instance`, `bw_finalize_bpf_instance`, `bw_archive_bpf_instance`
Change the state of an instance. The instance is read first, and a call the status does not allow is refused with the next step instead of being sent: start runs on an instance that was never started, resume on a suspended one that ran before, suspend on a running one, reset on a running one, finalize once all activities are completed (status `WF`), archive on any instance that is not active. Start and resume are kept apart on purpose: the service would accept start on a suspended instance and set its first activities back to open, completed ones included, and it would accept resume on an instance that never started and open nothing. After the call the status is read back, and a call the service accepted without changing the status is reported as an error. Archiving moves the instance to the archive and removes it from the runtime tables; the service has no way back.

### `bw_delete_bpf_instance`
Delete an instance. An instance is deleted while suspended: one that is active or waits to be finalized is refused unless `suspend_first: true` asks to suspend it in the same call. A finalized instance cannot be deleted, only archived.

### `bw_change_bpf_instance_owner`
Replace the owners of an instance with `owners`, users only: a team cannot own an instance.

### `bw_set_bpf_activity_performers`
Set the people of the activity instances of an instance: `performers` and `performer_teams` replace the performers, `reviewers` and `reviewer_teams` the reviewers. A role that is not passed keeps its people; the service itself replaces both roles at once, so the tool sends the ones in place along. Without further arguments every activity instance of the instance is changed; `activity` (name or ordinal) with `member`, or `activity_instance_id`, limits the change to one. A change that would leave an activity without a performer, or an activity that requires a review without a reviewer, is refused before anything is sent. The instance is read back afterwards.

### `bw_complete_bpf_activity`, `bw_reopen_bpf_activity`, `bw_approve_bpf_activity`, `bw_reject_bpf_activity`
Act on one activity instance, addressed by `activity_instance_id`, or by `instance_id` with `activity` (name or ordinal) and `member`, the value of the driving dimension. With `instance_id` the new status is read back and checked: the service answers without an error when it did nothing, so a status that did not change is reported as an error, and without `instance_id` the answer says that the change is not confirmed. Completing an activity that requires a review submits it to the reviewer (status `SU`), and the answer says so. BPC checks the role of the calling user: completing needs the performer, approving and rejecting the reviewer, reopening the performer or an owner of the instance, and only a completed activity that allows it can be reopened.

---

## Conversion Types

### `bw_get_conversion_type` _(Read only)_
Read a currency translation type (CTRT) or a unit conversion type (UOMT): how the source and the target currency or unit are determined — fixed, from the record or chosen when converting, from an InfoObject or a variable — and for a currency the exchange rate type (fixed or from a variable), the exchange rate (from the rate tables or an InfoObject), the rate type specifics, inverse, the FI route and the time reference; for a unit the factor determination and its InfoObject. Without `kind` both types are tried. `format: "raw"` returns the unmodified XML.

### `bw_create_conversion_type`
Create a currency translation type (`kind: "currency"`) or a unit conversion type (`kind: "unit"`), saved straight to the active version, with every option the modeling tools offer. `source` and `target` each take a `kind` — `data_dependent` (the default: for a source the currency or unit of the record, for a target the one chosen when converting), `fixed`, `infoobject` or `variable` — and a `name`. A currency type needs exactly one of `rate_type` and `rate_type_variable`, and takes an exchange rate from an InfoObject, `rate_specific` (buying, middle or selling rate — BW then switches the FI route off), `inverse`, `in_transformation_only`, `via_fi_modules`, and `time`: the current date (the default), a fixed date, a date variable, the key date of the query, or a time characteristic with its reference point (end of month, start of fiscal year, …), a shift and the period handling. A unit type takes `factors` — T006, an InfoObject, SI units, or two of them in order — with `factors_infoobject` for the InfoObject-based modes, and the two flags for an initial source unit and for leaving a value unconverted without a factor. The description is limited to 40 characters for a currency type and 60 for a unit type, which the tool checks before anything is written. The answer shows the object as stored. Delete with `bw_delete`, object type `ctrt` or `uomt` — BW deletes a conversion type even when a planning function still refers to it.

---

## Process Chains — authoring

### `bw_get_process_chain` _(Read only)_
Read a Process Chain (RSPC) definition — header metadata, scheduling and monitoring settings, all steps with type, variant, last execution status, conditional dependencies with DECISION branch labels, and automatically embedded variant configuration per step, including the values stored in the report variant of a program step. Set `include_variant_details=false` for a fast structural overview. Output format: `text` (default) or `raw` (full JSON).

### `bw_get_process_variant` _(Read only)_
Read the detail configuration of a single Process Chain step variant. Generic across all process types — oDetail rendered as indented JSON. Use process_type and variant_name from `bw_get_process_chain` output.

### `bw_get_program_variant` _(Read only)_
Read the values stored in an ABAP report variant (SE38 selection variant) — what a program step of a process chain runs with. `program` names the report, `report_variant` the variant; without it the variants of the program are listed. Every parameter appears with its value, every select-option with SIGN, OPTION, LOW and HIGH; empty fields are named in one line. A field that takes its value from a selection variable at runtime is marked with the variable: a TVARVC variable with its current value, or a dynamic date calculation with its name, text and offsets. Protected and hidden fields are marked. System variants (`CUS&…`, `SAP&…`) are read from client 000. `format: "raw"` returns the decoded variant as JSON with every row; the text shows up to 50 rows per select-option. A variant stored in a format the reader does not know is reported as unreadable instead of being shown with wrong values. Works on BW/4HANA and classic BW; needs the ADT DataPreview service. `bw_get_process_chain` shows the same values at each program step with a report variant.

### `bw_create_process_chain`
Create a Process Chain (RSPC) from a step and edge list — builds the model, creates a trigger-only skeleton, then updates it with the full model in one operation; optionally activates. Supported step types: `DTP_LOAD`, `ADSOACT`, `ADSOREM` (DSO request cleanup), `ABAP` (execute an ABAP program, optionally with an SE38 selection variant), `CHAIN` (local sub-chain start), `DECISION`, collectors `AND` / `OR` / `XOR`.

### `bw_update_process_chain`
Replace the step model (nodes and edges) of an existing Process Chain, preserving the existing trigger node and scheduling. Optionally overrides description and InfoArea. Replaces the whole step model, so every step that should survive must be listed — for a small change to a large chain prefer the in-place tools below.

### `bw_activate_process_chain`
Activate an existing Process Chain. Returns the top-level activation message, severity, and full log.

### `bw_start_process_chain`
Start a process chain once, now, as the BW/4HANA Cockpit does with "Execute": asynchronously, in the background under the technical user of the chain, independent of its start condition and without changing its scheduling. Returns the log ID of the run, its status and the messages of the steps reached so far. `wait_seconds` (up to 600) waits for the run to end, checking every five seconds. Follow the run with `bw_get_process_chain_run_detail`. The synchronous start is not offered: it runs inside the HTTP request, where an abort message of a step cannot be shown. BW/4HANA only.

### `bw_restart_process_chain_step`
Repeat a failed or canceled step of a process chain run, as the process chain monitor does with "Repeat": the step runs again as a new instance within the same run (step number `n-2`, `n-3`, …) and the chain continues from there along its success links. Use it once the cause of the failure is removed, instead of starting the whole chain again, which would run every finished step a second time. Without `process_id` the single failed or canceled step is repeated; with several, name one. Finished, running and never-run steps are refused. The backend answers the call the same whether or not it started anything, so the tool reads the run again and reports the new instance — or says that none is visible. BW/4HANA only.

### `bw_append_process_chain_dtp`
Add one DTP load step (optionally followed by its own DSO activation step) to an existing Process Chain. `before` / `after` place the whole block **in series** relative to an existing step — the target's incoming (or outgoing) edges are rerouted through the block, so the new steps really run ahead of (or behind) it. Without them the block is only appended behind the strand end and runs in parallel to the target's existing successors.

### `bw_swap_process_chain_dtp`
Swap one DTP load variant for another in an existing Process Chain, keeping the surrounding edges intact.

### `bw_add_process_chain_error_links`
Add on-error (negative) links to an existing Process Chain by mirroring the existing success links.

### `bw_create_decision_variant`
Create a DECISION process variant (a standalone TLOGO object) for use as a branch/decision step in a Process Chain.

### `bw_add_process_chain_program`
Add an "Execute ABAP Program" step (RSPC process type ABAP) to an existing Process Chain, optionally with a named SE38 selection variant. In-place edit — the program call is stored as an inline process variant inside the chain model (no separate variant object). Positioning via `before` / `after` / `predecessor` (default: strand end closest to the trigger); idempotent (a matching ABAP step is skipped), with ETag concurrency and transport handling.

### `bw_add_process_chain_decision`
Add a DECISION step to an existing Process Chain, referencing an existing, active decision variant (`bw_create_decision_variant`). In-place edit, so every other step stays as it is — including planning mode switches, which `bw_update_process_chain` cannot list. `before` guards an existing step: its incoming edges run into the decision and the continuing branch leads to it. `after` puts the decision between a step and its successors: they move onto the continuing branch, while steps reached only on error stay with the step. `continue_on` picks the branch the existing strand continues on (`then` by default); `other_branch_to` names the existing step the other branch leads to and is required, because the chain check refuses a decision with a branch that has no successor. The branch conditions are read from the variant. Idempotent per variant, with ETag concurrency and transport handling.

### `bw_add_process_chain_plswitch`
Add planning mode switch steps for planning-enabled aDSOs to an existing Process Chain: `PLSWITCHL` switches them to load mode, `PLSWITCHP` back to planning mode. In planning mode such an aDSO accepts no loads, so a chain that loads it typically runs switch to load mode → deletion → DTP → switch to planning mode. `mode: "load"` or `"plan"` adds one step and needs exactly one of `before` / `after` / `predecessor`; `mode: "bracket"` encloses the step named in `around` (usually the DTP) with both switches in one save. `datastores` takes one or more aDSOs; only those offered by the cockpit value help (active and planning-enabled) are accepted, and others are refused before anything is written. With `edge_mode: "both"` (default) the switch back to planning mode also runs when the load fails. In-place edit — the step is an inline process variant inside the chain model; idempotent per type and set of aDSOs, with ETag concurrency and transport handling.

### `bw_add_process_chain_edge`
Add one dependency between two existing steps of a Process Chain. Edge condition defaults to neutral out of the trigger or a collector, positive elsewhere; `sub_status` addresses a DECISION branch. An "always continue" dependency is two edges (positive plus negative), so call it twice. Idempotent — an identical edge is skipped without writing.

### `bw_remove_process_chain_edge`
Remove the dependency between two existing steps. By default both halves of an "always continue" link go; `status` narrows the removal to one of them.

### `bw_remove_process_chain_step`
Remove one step from a Process Chain together with its edges and its inline process variant. By default the gap is bridged — every predecessor takes over every successor, keeping the condition of the edge that ran into the removed step — so the strand stays connected. The trigger cannot be removed.

Steps are addressed by name in all three tools: a DTP or process-variant name, an aDSO held by an `ADSOACT`/`ADSOREM` step, the program of an `ABAP` step (or `PROGRAM/VARIANT`), a planning mode switch as `PLSWITCHL/ADSO_NAME` or `PLSWITCHP/ADSO_NAME`, a collector type, or `#<index>` using the step numbers from `bw_get_process_chain`. An ambiguous name is rejected with the candidates listed rather than resolved by guesswork.

---

## Process Chains — monitoring

### `bw_list_process_chain_runs` _(Read only)_
List execution runs of one or all process chains from the monitoring log — one row per run with overall status, runtime deviation, start/end timestamps and duration. Filter by chain name, start date range and status code. Each row carries the `log_id` to pass into `bw_get_process_chain_run_detail`. Ordered by start time descending, default 20 runs.

### `bw_list_process_chain_last_status` _(Read only)_
The latest execution status and scheduling state of every process chain in the system, one row per chain — last run status, runtime deviation, scheduling status, next scheduled start, and the `log_id` of the most recent run. Chains that have never run appear too. Optionally filtered by the status of the last run or by its start date range.

### `bw_get_process_chain_run_detail` _(Read only)_
The execution detail of one run — every process step with type, variant, status, timestamps and parent/child relationships, plus the full message log. `chain_id` and `log_id` come from the two listing tools above. This is the tool to diagnose a failed run: the message log carries the actual error.

---

## Requests, Runtime & Remodeling

### `bw_list_requests` _(Read only)_
List load requests for a target InfoProvider via the BW/4HANA manage API — status, last process status and last action, record count, timestamp, user, and TSN. The TSN feeds `bw_get_request`. On classic SAP BW (7.5 and lower) the manage API does not exist, so this tool is not offered there — use `bw_read_metadata_tables` on the provider (`ADSO`, `ODSO`, `CUBE`, `MPRO`) for the load history instead.

### `bw_get_request` _(Read only)_
Full status analysis of one load request in a single call — request header, DTP information (start/finish/duration), process step chain, the request message log, and the message log of each process step that runs under its own TSN. That last part is where a failed request activation keeps its reason: the request-level log carries only the messages of the load itself, so the activation step would otherwise appear as a red line with no error text anywhere. Output format: `text` (default) or `raw` (parsed JSON of all payloads).

### `bw_delete_request`
Delete load requests from an InfoProvider, removing the data they brought in along with their entry in request management. This is the precondition BW demands before several follow-up steps — above all switching a DTP from delta to full extraction, which BW refuses while delta requests remain in the target. Not the same as selective deletion of records by condition, which removes rows but leaves the request. Both kinds of request are handled as BW handles them: a load request in the inbound queue is deleted, an activation request is rolled back — and a rollback also undoes every later activation and removes the load request underneath it. `all_requests=true` with `target` clears a provider completely, the regular case before an extraction-mode change; one call handles at most 200 requests and says so when it reaches the limit, so use `bw_delete_adso_data_all` to empty an aDSO. Asynchronous: a successful call starts the deletion, confirm with `bw_list_requests`.

### `bw_activate_request`
Activate loaded data (DSO request activation) — move a finished load from the inbound table into the active data table and change log. This is the runtime request activation (BW/4HANA manage API), distinct from the modeling-object activation done by `bw_activate`; it applies only to aDSOs that have an activation step and runs asynchronously.

### `bw_list_remodeling_requests` _(Read only)_
List remodeling requests from the remodeling monitor — InfoProvider, rule, decoded status, last run, and creator. Remodeling restructures an existing InfoProvider (adding, deleting or reassigning a field) and converts the data it already holds. Filter by `info_provider` and by status (`N` not scheduled, `S` scheduled, `R` running, `C` completed, `E` error).

### `bw_get_remodeling_request` _(Read only)_
Full status of one remodeling request — header, the five processing steps (`CHECK`, `SAVE`, `CONVERT`, `ACTIVATE`, `CLEANUP`) with their individual status, and the application log messages grouped per step. The request is addressed by `info_provider` plus `remodeling_rule`; the internal request GUID is resolved automatically. This is the tool to diagnose a failed remodeling.

### `bw_run_remodeling`
Start, restart or reset a remodeling request — `action` = `execute` \ `restart` \ `reset` \ `reset_step`. `start` accepts `immediate` (default) or an ISO 8601 timestamp to schedule the background job. Runs asynchronously; monitor completion with `bw_get_remodeling_request`. Note: executing a rule restructures the InfoProvider and converts its existing data — this is not a plain reload and cannot simply be undone. Remodeling rules themselves are created in the BW Modeling Tools; this tool family monitors and runs the resulting requests.

---

## Push API

### `bw_get_push_schema`
Get the expected JSON schema for pushing data into a write-interface aDSO.

### `bw_push_data`
Push a JSON record array directly into a write-interface aDSO via the BW Push API (`/sap/bw4/v1/push/`).

---

## General

### `bw_activate`
Activate one or more BW objects. Handles impact analysis and automatically deactivated DTPs. Supports: `adso`, `iobj`, `trfn`, `dtp`, `rsds` (DataSource).

### `bw_check`
Run the activation checks of one BW object without activating it, as "Check" in the modeling tools does. The saved, inactive version is validated exactly as an activation would validate it; nothing is generated and the active version stays as it is. Needs no lock handle. Returns whether the object is consistent, with the errors, warnings and information messages of the check. Supports the object types of `bw_activate`. Read-only.

### `bw_unlock`
Release a lock on a BW object without activating (discard changes).

### `bw_delete`
Delete a BW object. Works for aDSO, InfoObject, InfoArea, DataSource (`rsds`, with `source_system`), and other types, including planning sequences (`plsq`), planning filters (`filter`) and conversion types (`ctrt`, `uomt`); a filter still used by a planning sequence is refused with the sequence named. The lock is released also when the delete is refused. A variable is deleted with `object_type: "variable"`; one named under `query` or `elem` is recognised and deleted the same way, so its name can be used again.

---
