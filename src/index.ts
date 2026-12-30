#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
} from '@modelcontextprotocol/sdk/types.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import { fileURLToPath } from 'node:url';
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';

import { closeAllSessions, createClientFromEnv, withSessionScope, type BwClient } from './bw-client.js';
import { currentClient } from './request-context.js';
import { filterToolsByScope, mayCall, requiredScope, scopesFor } from './scopes.js';
import { buildFocusedTools, resolveFocusedCall, toolMode, translateToolNames, type ToolDefinition } from './surface/focused.js';
import { undeclaredArguments } from './arguments.js';
import { redactBackend, trimBackendDocuments } from './redact.js';
import { presentTools } from './tool-presentation.js';
import { invalidArguments, withoutNulls } from './validate-arguments.js';
import {
  cachedPlatform,
  ensurePlatform,
  filterToolsByPlatform,
  platformInstructions,
  unavailableReason,
} from './platform.js';
import { bwGetAdso, bwCreateAdso, FieldDef, bwUpdateAdso, bwUpdateAdsoAddPureField, bwUpdateAdsoSettings, AdsoSettings, bwUpdateAdsoManageKeys, bwUpdateAdsoFieldProperties, FieldProperties, bwUpdateAdsoPartitions, PartitionSpec, bwUpdateAdsoStructure, type AdsoStructureArgs } from './tools/adso.js';
import { bwGetInfoObject, bwCreateInfoObject, bwUpdateInfoObject, AttributeDef } from './tools/infoobject.js';
import { bwGetTransformation, bwUpdateTransformation, bwCreateTransformation, bwSetTransformationRuntime, bwSetTransformationRoutine, bwDeleteTransformationRoutine, bwSetTransformationRoutineFields, bwSetTransformationExpertRoutine, bwUpdateTransformationSettings, bwManageTransformationRuleGroup, type RuleConversion, type LookupOptions, type TransformationSettingsArgs, type RuleGroupArgs } from './tools/transformation.js';
import { bwActivate, bwCheck } from './tools/activation.js';
import { bwSystemProfile } from './tools/system_profile.js';
import { bwReadMetadataTables } from './tools/metadata_tables.js';
import { bwGetDtps, bwGetDtp, bwCreateDtp, bwRunDtp, bwUpdateDtp, bwSetDtpFilterRoutine, bwUnlockDtp, DtpFilterSelectionInput, type UpdateDtpArgs } from './tools/dtp.js';
import { bwSearch, bwXref } from './tools/search.js';
import { bwDelete } from './tools/delete.js';
import { bwCreateInfoArea, bwMoveObject, bwGetInfoarea } from './tools/infoarea.js';
import { bwChangePackage, bwListChangeableTransports } from './tools/cto.js';
import { bwCreateInfosource, bwUpdateInfosource, bwGetInfosource, InfosourceField } from './tools/infosource.js';
import { bwPushData, bwGetPushSchema } from './tools/push.js';
import {
  bwGetHierarchy,
  bwCreateHierarchy,
  bwUpdateHierarchy,
  bwDeleteHierarchy,
  type HierarchyNodeInput,
} from './tools/hierarchy.js';
import { bwGetQuery, bwCreateQuery } from './tools/query.js';
import { bwCheckQueryComponent } from './tools/query_check.js';
import { bwCreateVariable, CreateVariableArgs, type FormulaDimension, type VariableDefaultValue, type VariableDefaultNode } from './tools/variable.js';
import { bwUpdateQueryLayout, bwUpdateQueryFilter, bwUpdateQueryKeyFigures, bwUpdateQuerySettings, EXCEPTION_AGGREGATION_TYPES, LayoutOperation, FilterOperation, KeyFigureOperation, UpdateQuerySettingsArgs } from './tools/query_update.js';
import { bwUpdateQueryCharacteristic, UpdateQueryCharacteristicArgs } from './tools/query_characteristic.js';
import { bwUpdateQueryCells, UpdateQueryCellsArgs } from './tools/query_cells.js';
import { bwCopyQueryComponent, bwGenerateQuery, CopyComponentArgs, GenerateQueryArgs } from './tools/component_copy.js';
import { bwUpdateQueryExceptions, UpdateQueryExceptionsArgs } from './tools/query_exceptions.js';
import { bwUpdateQueryConditions, UpdateQueryConditionsArgs } from './tools/query_conditions.js';
import {
  bwGetCompositeProvider,
  bwCreateCompositeProvider,
  bwUpdateCompositeProviderInput,
  bwUpdateCompositeProviderMapping,
  bwUpdateCompositeProviderJoin,
  bwRemoveCompositeProviderJoin,
  bwUpdateCompositeProviderSettings,
  bwUpdateCompositeProviderFields,
  bwUpdateCompositeProviderGroup,
  bwUpdateCompositeProviderNavigationAttributes,
  NameUsage, parseFieldMappings, bwUpdateCompositeProviderFilter, bwReplaceCompositeProviderInput, bwInsertCompositeProviderNode, bwRemoveCompositeProviderNode, bwUpdateCompositeProviderTemporalJoin } from './tools/composite_provider.js';
import { bwUpdateCompositeProvider, CompositeProviderFieldAction } from './tools/composite_provider_update.js';
import { selectNode, scopeNotes } from './tools/composite_provider_nodes.js';
import { bwGetCkf, bwGetRkf, bwGetStructure, bwGetVariable } from './tools/cp_components.js';
import { bwCreateRkf, CreateRkfArgs } from './tools/rkf_create.js';
import {
  bwCreateCkf,
  bwUpdateCkf,
  bwUpdateRkf,
  bwCreateStructure,
  bwUpdateStructure,
  bwUpdateVariable,
  CreateCkfArgs,
  UpdateCkfArgs,
  UpdateRkfArgs,
  CreateStructureArgs,
  UpdateStructureArgs,
  UpdateVariableArgs,
} from './tools/elem_write.js';
import { bwListContents } from './tools/repository.js';
import { bwListSourceSystems, bwListDatasources, bwGetSourceSystem, bwGetDatasource, bwPreviewDatasource, bwListRemoteEntities, bwCreateDatasource, bwChangeDatasourceDelta, bwSetDatasourceFields, bwReplicateDatasource } from './tools/datasource.js';
import { bwGetDataflow } from './tools/dataflow.js';
import { bwQueryStatistics } from './tools/query_statistics.js';
import { bwListAfoWorkbooks, bwGetAfoWorkbook } from './tools/afo_workbooks.js';
import { bwSaveAfoWorkbook } from './tools/afo_workbook_save.js';
import { bwQueryData, bwGetFilterValues, InfoObjectState, VariableInput, DrillOperation } from './tools/reporting.js';
import { bwGetRoles, bwGetQueryRoles, bwSetQueryRoles, bwGetRoleQueries } from './tools/roles.js';
import { bwGetKeyFigureFolders, bwUpdateKeyFigureFolders, type UpdateKeyFigureFoldersArgs } from './tools/component_folders.js';
import { bwGetProcessChain } from './tools/processchain.js';
import { bwGetProcessVariant } from './tools/processvariant.js';
import { bwGetProgramVariant } from './tools/program_variant.js';
import {
  bwListRequests,
  bwGetRequest,
  bwActivateRequest,
  bwDeleteRequest,
  defaultRequestStorages,
} from './tools/request_monitor.js';
import {
  bwSetAdsoPlanningMode,
  bwDeleteAdsoDataAll,
  bwDeleteAdsoDataSelective,
  type PlanningMode,
  type SelectiveDeletionCondition,
} from './tools/adso_data.js';
import {
  bwListRemodelingRequests,
  bwGetRemodelingRequest,
  bwRunRemodeling,
  type RemodelingAction,
} from './tools/remodeling.js';
import { bwGetOpenHub, bwCreateOpenHub, bwUpdateOpenHub, type OpenHubCreateOptions, type OpenHubUpdateOptions } from './tools/openhub.js';
import {
  bwGetAggregationLevel,
  bwCreateAggregationLevel,
  bwUpdateAggregationLevelFields,
  AggregationLevelFieldAction,
  bwGetPlanningProperties,
  bwGetPlanningSequence,
  bwGetPlanningFunction,
  bwGetPlanningFilter,
} from './tools/planning.js';
import {
  bwUpdatePlanningFunction,
  bwCreatePlanningFunction,
  type CharUsageChange,
  type ConditionChange,
  type ParameterChange,
} from './tools/planning_function_write.js';
import {
  bwCreateConversionType,
  bwGetConversionType,
  FACTOR_DETERMINATION,
  PERIOD_HANDLING,
  RATE_SPECIFIC,
  SIDE_KINDS,
  TIME_KINDS,
  TIME_REFERENCES,
  type ConversionKind,
  type ConversionTypeInput,
} from './tools/conversion_type.js';
import { resolveLogonUser } from './tools/logon_user.js';
import { bwCreatePlanningSequence, bwUpdatePlanningSequence, type CreatePlanningSequenceArgs, type UpdatePlanningSequenceArgs } from './tools/planning_sequence_write.js';
import { bwCreatePlanningFilter, bwUpdatePlanningFilter, type CreatePlanningFilterArgs, type UpdatePlanningFilterArgs } from './tools/planning_filter_write.js';
import { bwListProcessChainRuns, bwGetProcessChainRunDetail, bwListProcessChainLastStatus } from './tools/process_chain_monitor.js';
import { bwCreateProcessChain, bwUpdateProcessChain, bwActivateProcessChain, bwAddProcessChainErrorLinks, bwSwapProcessChainDtp, bwAppendProcessChainDtp, bwAddProcessChainProgram, bwAddProcessChainDecision, bwAddProcessChainPlanningSwitch, bwAddProcessChainEdge, bwRemoveProcessChainEdge, bwRemoveProcessChainStep, bwCreateDecisionVariant, CreateProcessChainParams, UpdateProcessChainParams, EdgeDef, EdgeStatus, TriggerEventConfig } from './tools/processchain_write.js';
import { bwStartProcessChain, bwRestartProcessChainStep, MAX_WAIT_SECONDS } from './tools/process_chain_run.js';
import { bwCreateTransportTask, bwMoveTransportObjects, bwReassignTransportTask, type TransportObjectRef } from './tools/transport.js';
import { bwListBpfTemplates, bwListBpfTemplateVersions, bwGetBpfTemplate, bwGetBpfReportVariables, bwListBpfWebApplications } from './tools/bpf.js';
import {
  bwCreateBpfTemplate, bwCopyBpfTemplate, bwNewBpfTemplateVersion, bwEditBpfTemplate, bwUpdateBpfTemplate, bwValidateBpfTemplate,
  bwActivateBpfTemplate, bwUnlockBpfTemplate, bwDeleteBpfTemplateDraft, bwAddBpfTemplateToTransport,
  bwAddBpfActivity, bwUpdateBpfActivity, bwRemoveBpfActivity, bwMoveBpfActivity,
  bwAddBpfAction, bwUpdateBpfAction, bwRemoveBpfAction, bwMoveBpfAction,
  type TemplateTarget as BpfTemplateTarget,
} from './tools/bpf_write.js';
import {
  bwGetBpfMonitor, bwListBpfInstances, bwGetBpfInstance, bwListBpfTodo, bwListBpfReopenActivities,
  bwCreateBpfInstance, bwBpfInstanceAction, bwDeleteBpfInstance, bwChangeBpfInstanceOwner, bwSetBpfActivityPerformers, bwBpfActivityAction,
} from './tools/bpf_instance.js';

// Map the snake_case trigger_event tool argument to the TriggerEventConfig shape.
function mapTriggerEvent(raw: unknown): TriggerEventConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const e = raw as Record<string, unknown>;
  if (e['event_id'] === undefined) return undefined;
  return {
    eventId: e['event_id'] as string,
    eventParameter: e['event_parameter'] as string | undefined,
    eventType: e['event_type'] as string | undefined,
    onlyOnce: e['only_once'] as boolean | undefined,
  };
}

// Map one process-chain step from the tool's snake_case schema onto the builder's step
// model. Shared by bw_create_process_chain and bw_update_process_chain so both accept the
// same step types. An ABAP step's SE38 selection variant arrives as program_variant,
// because the step-level "variant" field already names the DECISION variant.
function mapChainStep(s: Record<string, unknown>): Record<string, unknown> {
  const base: Record<string, unknown> = { id: s['id'], type: s['type'] };
  const copy = (from: string, to = from) => {
    if (s[from] !== undefined) base[to] = s[from];
  };
  copy('dtp');
  copy('variant');
  copy('description');
  copy('datastores');
  copy('requestsSequential');
  copy('errorOnNonActivation');
  copy('remDatastores');
  copy('object');
  copy('program');
  copy('program_variant', 'variant');
  copy('program_package', 'programPackage');
  copy('program_description', 'programDescription');
  copy('variant_description', 'variantDescription');
  copy('synchronous');
  copy('local');
  return base;
}

// Filter properties shared by bw_create_dtp and bw_update_dtp. The selection of a field is
// always written as a whole: repeated calls replace it, they do not add to it.
const DTP_FILTER_SCHEMA_PROPS = {
  filter_field: {
    type: 'string',
    description:
      'Filter field to set. Use the exact field name from bw_get_dtp; a name that does not ' +
      'exist is rejected. Requires filter_value or filter_selections.',
  },
  filter_value: {
    type: 'string',
    description:
      'One or more values for an Equal selection, comma-separated (e.g. "VAL1,VAL2,VAL3"). ' +
      'REPLACE semantics: the list is the complete selection of that field, so pass all values ' +
      'in one call. An empty string selects the BW initial value (not the literal "#"). ' +
      'For ranges, patterns, exclusions or values containing a comma, use filter_selections. ' +
      'Look values up with bw_get_filter_values first — a wrong value activates cleanly and ' +
      'filters everything away.',
  },
  filter_excluding: {
    type: 'boolean',
    description:
      'If true, all values of filter_value are excluded instead of included. Default false. ' +
      'Applies to filter_value only; filter_selections carries a sign per entry.',
  },
  filter_selections: {
    type: 'array',
    description:
      'Full selection vocabulary for one filter field, equivalent to an ABAP RANGE table. ' +
      'REPLACE semantics like filter_value, and mutually exclusive with it. Each entry is ' +
      'validated against the operators the field itself publishes, so an unsupported operator ' +
      'is an error instead of a silently ignored setting.',
    items: {
      type: 'object',
      properties: {
        operator: {
          type: 'string',
          enum: ['Equal', 'NotEqual', 'Between', 'ContainsPattern', 'GreaterThan', 'GreaterEqual', 'LessThan', 'LessEqual'],
          description:
            'Selection operator (default "Equal"). RANGE equivalents: EQ = Equal, NE = NotEqual, ' +
            'BT = Between, CP = ContainsPattern (use "*" as the wildcard), GT/GE/LT/LE = the ' +
            'comparison operators. The comparison operators are include-only on the fields seen ' +
            'so far; the field metadata decides.',
        },
        sign: {
          type: 'string',
          enum: ['I', 'E'],
          description: 'I = include (default), E = exclude. Includes and excludes may be mixed on one field.',
        },
        low: {
          type: 'string',
          description: 'Value, lower bound (Between) or pattern (ContainsPattern). Empty string = BW initial value.',
        },
        high: {
          type: 'string',
          description: 'Upper bound. Only for operator "Between", where it is mandatory.',
        },
      },
      required: ['low'],
    },
  },
} as const;

/** Properties of an exception aggregation, shared by the CKF and the query member tools. */
/** Properties, restrictions and folder of a reusable restricted or calculated key figure. */
const MEASURE_PROPERTIES = {
  type: 'object',
  description:
    'Display and planning properties of the key figure itself, which every query and structure showing it ' +
    'starts from. Only the fields given are changed.',
  properties: {
    decimals: { type: 'integer', minimum: 0, maximum: 9, description: 'Number of decimal places (0-9).' },
    scaling: { description: 'Scaling as a power of ten, 0-9 (3 = thousands), or false to restore the default.' },
    sign_inversion: { type: 'boolean', description: 'Invert the +/- sign.' },
    hidden: { description: 'Visibility: "hide", "showAlways", "showNever", or false to restore the default.' },
    constant_selection: { type: 'boolean', description: 'Constant selection on the key figure as a whole.' },
    calculation: {
      description:
        'Local calculation, or false to restore the default: result_as, single_values_as, apply_to_result, ' +
        'cumulation, aggr_direction, with the values of bw_update_query_key_figures.',
      properties: {
        result_as: { type: 'string' },
        single_values_as: { type: 'string' },
        apply_to_result: { type: 'boolean' },
        cumulation: { type: 'boolean' },
        aggr_direction: { type: 'string', enum: ['blank', 'alongRows', 'alongColumns'] },
      },
    },
    emphasize: { type: 'boolean', description: 'Highlight the values of the key figure.' },
    input_mode: { description: 'Input readiness in a planning query: "inputReady", "not", or false for the default.' },
    disaggregation: {
      description: 'How an entered value is distributed: "copy", "no", "absolute", "delta", or false for the default.',
    },
    currency_conversion: {
      description:
        'Currency translation, or false to remove it. type names a currency translation type usable on the ' +
        'InfoProvider; a type that leaves the target open needs target (a currency key) or target_variable ' +
        '(a variable on 0CURRENCY).',
      properties: { type: { type: 'string' }, target: { type: 'string' }, target_variable: { type: 'string' } },
    },
    unit_conversion: {
      description:
        'Unit conversion, or false to remove it. type names a unit conversion type usable on the InfoProvider; ' +
        'a type that leaves the target open needs target (a unit key) or target_variable (a variable on 0UNIT).',
      properties: { type: { type: 'string' }, target: { type: 'string' }, target_variable: { type: 'string' } },
    },
  },
} as const;

const RKF_RESTRICTION_ITEM = {
  type: 'object',
  description:
    'One characteristic, in one of two forms. With "characteristic": fixed values under one operator, each ' +
    'checked against the InfoProvider before anything is written. With "infoobject": the form a structure ' +
    'member takes, which also holds variables, hierarchy nodes and an operator per value; of these only ' +
    'hierarchy nodes are checked beforehand.',
  properties: {
    characteristic: { type: 'string', description: 'Characteristic to restrict (e.g. "IOBJ_NAME"), with operator, values (low / high) and exclude.' },
    operator: {
      type: 'string',
      enum: ['Equal', 'Between', 'LessThan', 'GreaterThan', 'LessEqual', 'GreaterEqual', 'Contains'],
      description: 'With characteristic: comparison operator for all values (default "Equal").',
    },
    exclude: { type: 'boolean', description: 'With characteristic: exclude the listed values instead of including them.' },
    infoobject: { type: 'string', description: 'Characteristic to restrict (e.g. "IOBJ_NAME"), with values (value / high / operator / exclude) and variables.' },
    values: {
      type: 'array',
      description:
        'With characteristic: { "low": "...", "high": "..." }, high only for "Between". With infoobject: ' +
        '{ "value": "...", "high": "...", "operator": "...", "exclude": true }, and an interval can take its ' +
        'bounds from variables (variable, offset, high_variable, high_offset).',
      items: {
        type: 'object',
        properties: {
          low: { type: 'string', description: 'Value, or lower bound of a range (with characteristic).' },
          value: { type: 'string', description: 'Value, or lower bound of an interval (with infoobject).' },
          high: { type: 'string', description: 'Upper bound.' },
          operator: {
            type: 'string',
            enum: ['Equal', 'GreaterEqual', 'GreaterThan', 'LessEqual', 'LessThan', 'ContainsPattern'],
            description: 'With infoobject: comparison for a single value (default Equal).',
          },
          exclude: { type: 'boolean', description: 'With infoobject: exclude this value.' },
          variable: { type: 'string', description: 'With infoobject: variable supplying the lower bound of an interval.' },
          offset: { type: 'integer', description: 'Offset added to variable.' },
          high_variable: { type: 'string', description: 'With infoobject: variable supplying the upper bound.' },
          high_offset: { type: 'integer', description: 'Offset added to high_variable.' },
          node_type: {
            type: 'string',
            enum: ['text', 'subtree', 'value'],
            description:
              'With hierarchy: which node is meant when several carry the name — "text" for a text node, "subtree" for a ' +
              'characteristic value with the nodes below it, "value" for the characteristic value alone.',
          },
        },
      },
    },
    hierarchy: {
      type: 'string',
      description:
        'With infoobject: hierarchy of the characteristic (e.g. "HIERARCHY_NAME"). Each value is then a node of ' +
        'that hierarchy and restricts to the node and everything below it; intervals and exclusions are not ' +
        'available for nodes. Also the hierarchy node_variable selects nodes of.',
    },
    node_variable: {
      type: 'string',
      description:
        'With infoobject: hierarchy node variable on this characteristic (e.g. "VAR_NAME"); requires hierarchy.',
    },
    variables: {
      type: 'array',
      description:
        'With infoobject: variables restricting the characteristic, alone or next to values. They are embedded ' +
        'in the key figure on save.',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Technical name of the variable (e.g. "VAR_NAME").' },
          operator: {
            type: 'string',
            enum: ['Equal', 'GreaterEqual', 'GreaterThan', 'LessEqual', 'LessThan'],
            description: 'Comparison with the variable value (default Equal).',
          },
          offset: { type: 'integer', description: 'Offset added to the variable value (e.g. -1).' },
          exclude: { type: 'boolean', description: 'Exclude the variable value. Only with the operator Equal.' },
        },
        required: ['name'],
      },
    },
    constant_selection: {
      type: 'boolean',
      description:
        'Constant selection on this characteristic: the restriction stays as it is when the query is filtered ' +
        'or drilled down by the characteristic.',
    },
  },
} as const;

const MEASURE_FOLDER_DESCRIPTION =
  'Name of the folder the key figure is filed under in the list of reusable key figures of its InfoProvider. ' +
  'The folder must exist for this kind of key figure; bw_get_key_figure_folders lists the folders, ' +
  'bw_update_key_figure_folders creates them.';

/** One characteristic restriction of a structure member, in a query or in a reusable structure. */
const MEMBER_RESTRICTION_ITEM = {
  type: 'object',
  properties: {
    infoobject: {
      type: 'string',
      description: 'Characteristic technical name to restrict (e.g. "IOBJ_NAME").',
    },
    hierarchy: {
      type: 'string',
      description:
        'Hierarchy of the characteristic (e.g. "HIERARCHY_NAME"). When set, each value is a ' +
        'node of that hierarchy: a text node by its name, or a characteristic value in the tree by its ' +
        'external or internal key. A text node restricts to everything below it; a characteristic value ' +
        'with nodes below it needs node_type "subtree" (with them) or "value" (the value alone). ' +
        'Intervals and exclusions are not available for nodes. Also the hierarchy node_variable selects nodes of.',
    },
    hierarchy_version: {
      type: 'string',
      description:
        'With hierarchy: the hierarchy version the nodes are taken from. Omitted, the restriction follows the ' +
        'version the query runs with.',
    },
    hierarchy_date: {
      type: 'string',
      description:
        'With hierarchy: key date the hierarchy is read on (YYYYMMDD or YYYY-MM-DD). Omitted, the restriction ' +
        'follows the key date of the query. Needed for a hierarchy that is valid for a period only: without it ' +
        'such a hierarchy is not found.',
    },
    node_variable: {
      type: 'string',
      description:
        'Hierarchy node variable (type HierarchyNodes) on this characteristic (e.g. "VAR_NAME"); ' +
        'requires hierarchy. It is embedded in the query on save.',
    },
    constant_selection: {
      type: 'boolean',
      description:
        'Constant selection on this characteristic only: the restriction on it ignores the filter and the ' +
        'drill-down, while the other characteristics of the member follow them.',
    },
    variables: {
      type: 'array',
      description:
        'Variables restricting the characteristic, alone or next to values (e.g. the month ' +
        'before the one entered: offset -1). They are embedded in the query on save. Not for ' +
        'hierarchy node variables.',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Technical name of the variable (e.g. "VAR_NAME").' },
          operator: {
            type: 'string',
            enum: ['Equal', 'GreaterEqual', 'GreaterThan', 'LessEqual', 'LessThan'],
            description: 'Comparison with the variable value (default Equal).',
          },
          offset: { type: 'integer', description: 'Offset added to the variable value (e.g. -1).' },
          exclude: { type: 'boolean', description: 'If true, the variable value is excluded. Only with the operator Equal.' },
        },
        required: ['name'],
      },
    },
    values: {
      type: 'array',
      description:
        'Restriction values (single values with an operator, intervals via "high", exclusions ' +
        'via "exclude"), or node names when hierarchy is set. An interval can take its bounds ' +
        'from variables ("variable", "high_variable") with an offset.',
      items: {
        type: 'object',
        properties: {
          value: {
            type: 'string',
            description:
              'External (display) value (lower bound of an interval). Omitted when "variable" ' +
              'supplies the lower bound.',
          },
          operator: {
            type: 'string',
            enum: ['Equal', 'GreaterEqual', 'GreaterThan', 'LessEqual', 'LessThan', 'ContainsPattern'],
            description: 'Comparison for a single value (default Equal). Not on an interval or a node.',
          },
          variable: {
            type: 'string',
            description: 'Variable supplying the lower bound of an interval instead of "value" (e.g. "VAR_NAME").',
          },
          offset: { type: 'integer', description: 'Offset added to "variable" (e.g. -11).' },
          high_variable: {
            type: 'string',
            description: 'Variable supplying the upper bound of an interval instead of "high".',
          },
          high_offset: { type: 'integer', description: 'Offset added to "high_variable".' },
          internal_value: {
            type: 'string',
            description: 'Internal value for "value". Defaults to value if omitted.',
          },
          node_type: {
            type: 'string',
            enum: ['text', 'subtree', 'value'],
            description:
              'Only with hierarchy: which node is meant when several carry the same name — "text" for the ' +
              'text node, "subtree" for a characteristic value with all nodes below it, "value" for the ' +
              'characteristic value alone. A characteristic value with nodes below it is always both of the ' +
              'latter. Without node_type such a name is refused with the candidates listed.',
          },
          description: {
            type: 'string',
            description: 'Optional description for "value".',
          },
          high: {
            type: 'string',
            description: 'Upper bound (external value) of an interval. When set, the restriction becomes "Between".',
          },
          high_internal_value: {
            type: 'string',
            description: 'Internal value for "high". Defaults to high if omitted.',
          },
          high_description: {
            type: 'string',
            description: 'Optional description for "high".',
          },
          exclude: {
            type: 'boolean',
            description: 'If true, this restriction is an exclusion ("not equal").',
          },
        },
      },
    },
  },
  required: ['infoobject'],
};

const EXCEPTION_AGGREGATION_PROPS = {
  type: {
    type: 'string',
    enum: [...EXCEPTION_AGGREGATION_TYPES],
    description:
      'Aggregation type: SUM, MAX, MIN, AVG (all values), AV0 (average of non-zero values), AV1 / AV2 ' +
      '(average weighted by calendar / working days), CNT (count all), CN0 (count non-zero), FIR / LAS ' +
      '(first / last value), NO1 / NO2 / NOP (no aggregation if more than one record / value / non-zero ' +
      'value), STD, VAR. Any other literal is refused, because the backend would silently store standard ' +
      'aggregation instead.',
  },
  reference_characteristic: {
    type: 'string',
    description: 'Reference characteristic the exception aggregation runs over (e.g. "IOBJ_NAME").',
  },
  reference_characteristics: {
    type: 'array',
    items: { type: 'string' },
    maxItems: 5,
    description: 'Several reference characteristics (up to five). Takes precedence over reference_characteristic.',
  },
  exclude: {
    type: 'boolean',
    description: 'Aggregate over all characteristics except the reference characteristics. Default false.',
  },
};

// ── Tool definitions ─────────────────────────────────────────────────────────


const PLSE_CHANGE_PROPERTIES = {
  char_usage: {
    type: 'array',
    description:
      'Characteristic usage per characteristic. FIELDS_TO_BE_CHANGED: the function may change ' +
      'its values, and records that differ in it are processed together. FIELD_FOR_CONDITIONS: ' +
      'not changed, but conditions may restrict it. NONE: neither. Every characteristic that is ' +
      'not FIELDS_TO_BE_CHANGED is a block characteristic — the function runs once per ' +
      'combination of their values. On a CompositeProvider the bare characteristic name is ' +
      'accepted as well as the prefixed one.',
    items: {
      type: 'object',
      properties: {
        characteristic: { type: 'string', description: 'Characteristic name (e.g. "IOBJ_NAME").' },
        usage: { type: 'string', enum: ['FIELDS_TO_BE_CHANGED', 'FIELD_FOR_CONDITIONS', 'NONE'] },
      },
      required: ['characteristic', 'usage'],
    },
  },
  conditions: {
    type: 'array',
    description:
      'Conditions of the rule, per characteristic. The given constraints replace every ' +
      'constraint the characteristic has; an empty or omitted constraints list removes the ' +
      'condition. A condition is only valid on a characteristic with usage FIELD_FOR_CONDITIONS.',
    items: {
      type: 'object',
      properties: {
        characteristic: { type: 'string', description: 'Characteristic name (e.g. "IOBJ_NAME").' },
        constraints: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              operator: {
                type: 'string',
                enum: ['Equal', 'NotEqual', 'Between', 'NotBetween', 'Less', 'LessEqual', 'Greater', 'GreaterEqual'],
                description: 'Defaults to "Equal".',
              },
              value: { type: 'string', description: 'Constant value in external (display) format, as entered in the modeling tools — a calendar month as "MM.YYYY", not "YYYYMM".' },
              to_value: { type: 'string', description: 'Upper bound for Between / NotBetween.' },
              variable: { type: 'string', description: 'Variable name, used instead of value (e.g. "VARIABLE_NAME").' },
              exclude: { type: 'boolean', description: 'Exclude the selection instead of including it.' },
            },
          },
        },
      },
      required: ['characteristic'],
    },
  },
  parameters: {
    type: 'array',
    description:
      'Parameter values of the rule, as shown in the parameter tree of bw_get_planning_function. ' +
      'Applies to single-value parameters; a nested one may be named by its path ' +
      '("STRUCTURE/FIELD") or, where unambiguous, by its own name. Pass value for a constant ' +
      'or variable for a variable reference. The FOX code of a FORMULA function is the value ' +
      'of its FLINE parameter. A key figure selection (e.g. KYFSEL) takes key_figures, a data ' +
      'selection (e.g. the from and to selections of a copy) takes selection. In a table parameter ' +
      'row n of every field belongs together; row = current rows + 1 adds a row.',
    items: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Parameter name or path (e.g. "PARAM_NAME").' },
        value: { type: 'string', description: 'Constant value in external (display) format. Multi-line FOX code may use plain line breaks.' },
        variable: { type: 'string', description: 'Variable name (e.g. "VARIABLE_NAME").' },
        row: {
          type: 'number',
          description:
            'For a table parameter: the 1-based table row to set. Required when the parameter ' +
            'holds several values; the key figure selection next to it says which row is which.',
        },
        key_figures: {
          type: 'array',
          items: { type: 'string' },
          description: 'For a key figure selection: the key figures (e.g. "KYF_NAME"), or ["*"] for all of them.',
        },
        selection: {
          type: 'array',
          description:
            'For a data selection: the restriction per characteristic, in the same form as conditions. ' +
            'Replaces the selection of the row.',
          items: {
            type: 'object',
            properties: {
              characteristic: { type: 'string', description: 'Characteristic name (e.g. "IOBJ_NAME").' },
              constraints: {
                type: 'array',
                items: { type: 'object' },
                description: 'As in conditions: operator, value, to_value, variable, exclude.',
              },
            },
            required: ['characteristic'],
          },
        },
      },
      required: ['name'],
    },
  },
  rule: {
    type: 'number',
    description: 'For function types with several rules: the 1-based rule that conditions and parameters apply to. Defaults to 1.',
  },
  transport: {
    type: 'string',
    description: 'Transport request number. Required on systems with transport obligation.',
  },
};

// Shared by the Business Process Flow tools.
const BPF_ENVIRONMENT = { type: 'string', description: 'BPC environment (e.g. "MYENV").' };
const BPF_TEMPLATE = { type: 'string', description: 'Id of the BPF template (e.g. "TEMPLATE_ID").' };
const BPF_INSTANCE = { type: 'string', description: 'Id of the process instance.' };
const BPF_FORMAT = { type: 'string', enum: ['text', 'raw'], description: '"text" (default) or "raw" for the JSON of the service.' };
const BPF_AUTO_VERSION = {
  type: 'boolean',
  description:
    'When the template is released and has no draft: create the next version as a draft and change that (default false, the call then stops and says so).',
};
const BPF_ACTIVITY_REF = { type: ['string', 'number'], description: 'The activity, by its name or its ordinal number.' };
const BPF_ACTION_REF = { type: ['string', 'number'], description: 'The action, by its name or its ordinal number in the workspace.' };
const BPF_HUMAN_ROLE = {
  type: 'string',
  enum: ['performer', 'reviewer'],
  description: 'Whose workspace of the activity: "performer" (default) or "reviewer".',
};
const BPF_ACTION_TARGET = {
  workbook: { type: 'string', description: 'For open_workbook: technical name of the Analysis for Office workbook (e.g. "WORKBOOK_NAME").' },
  query: { type: 'string', description: 'For open_query: technical name of the query (e.g. "QUERY_NAME").' },
  merge_variables: { type: 'boolean', description: 'For open_workbook and open_query: merge the variables of all data sources into one group (default true).' },
  variables: {
    type: 'array',
    description:
      'For open_workbook and open_query: how variables are prefilled. Each entry names a variable and either source "context" (filled from the workspace context; ' +
      'only where the reference characteristic is an identity dimension or the driving dimension) or values (fixed values). A variable that is not named is not prefilled on a new action and keeps its assignment on an existing one.',
    items: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Technical name of the variable.' },
        source: { type: 'string', enum: ['context'], description: '"context": fill from the workspace context.' },
        values: {
          type: 'array',
          description: 'Fixed values, one entry per value.',
          items: {
            type: 'object',
            properties: {
              internal: { type: 'string', description: 'Value in internal format; for a compounded characteristic the composed key.' },
              external: { type: 'string', description: 'Value in external format (default: the internal one).' },
              display: { type: 'string', description: 'Text shown for the value (default: the external value).' },
              compoundings: {
                type: 'array',
                description: 'For a compounded characteristic: its parts.',
                items: {
                  type: 'object',
                  properties: {
                    infoobject: { type: 'string', description: 'InfoObject of the part.' },
                    internal: { type: 'string', description: 'Value of the part in internal format.' },
                    external: { type: 'string', description: 'Value of the part in external format (default: the internal one).' },
                  },
                  required: ['infoobject', 'internal'],
                },
              },
            },
            required: ['internal'],
          },
        },
      },
      required: ['name'],
    },
  },
  role: { type: 'string', description: 'For open_web_application: launchpad role of the registered application.' },
  instance: { type: 'string', description: 'For open_web_application: launchpad instance of the registered application.' },
  alias: { type: 'string', description: 'For open_web_application: application alias, instead of or in addition to role and instance.' },
  parameters: {
    type: 'array',
    description:
      'For open_web_application: how parameters are filled. Each entry names a parameter and exactly one of source "context" (a parameter that refers to an InfoObject), ' +
      'member (a fixed member for such a parameter, as the value help returns it) or value (a text, for a parameter without a reference).',
    items: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Name of the parameter.' },
        source: { type: 'string', enum: ['context'], description: '"context": fill from the workspace context.' },
        value: { type: 'string', description: 'Fixed text, for a parameter without an InfoObject reference.' },
        member: { type: 'object', description: 'Fixed member: the object of the value help, with at least dimensionName, iobjnm, name, uniqueName, extId, displayName, noCompoundedValue, compounding.' },
      },
      required: ['name'],
    },
  },
  properties: {
    type: 'array',
    description: 'For open_url: the properties of the action as they are stored, since this type has no convenience parameters.',
    items: {
      type: 'object',
      properties: { name: { type: 'string', description: 'Property name.' }, value: { type: 'string', description: 'Property value.' } },
      required: ['name', 'value'],
    },
  },
};
const BPF_INSTANCE_VERBS = {
  start: 'Start a BPF process instance that was never started: it becomes active and its first activities open. A suspended instance that ran before is refused, because start would reopen its first activities; resume continues it.',
  suspend: 'Suspend a BPF process instance that is active or waits to be finalized.',
  resume: 'Resume a suspended BPF process instance. An instance that was never started is refused; start opens its first activities.',
  reset: 'Reset a running BPF process instance to its initial state: the first activities open again, the others are pending.',
  finalize: 'Finalize a BPF process instance whose activities are all completed.',
  archive: 'Archive a BPF process instance that is not active: it is moved to the archive and removed from the runtime tables, and the service cannot bring it back.',
};
const BPF_ACTIVITY_VERBS = {
  complete: 'Complete an activity instance of a BPF process instance. The calling user must be its performer; owning the process is not enough. An activity that requires a review is submitted to the reviewer instead.',
  reopen: 'Reopen a completed activity instance of a BPF process instance. The calling user must be its performer or an owner of the instance, and the activity must allow reopening.',
  approve: 'Approve a submitted activity instance of a BPF process instance. The calling user must be its reviewer.',
  reject: 'Reject a submitted activity instance of a BPF process instance. The calling user must be its reviewer.',
};

const TOOL_DEFINITIONS = [
    {
      name: 'bw_search',
      description:
        'Universal search for BW objects by name or description. Use this whenever the user wants to find, list, or look up any BW object — aDSOs, queries (ELEM), transformations (TRFN), DTPs (DTPA), InfoObjects (IOBJ), InfoSources (TRCS), CompositeProviders (HCPR), DataSources (RSDS), InfoAreas (AREA), process chains (RSPC), and any other TLOGO type. ' +
        'Supports wildcards (e.g. "Z*" to find all objects starting with Z). ' +
        'Pass object_type to restrict results to a single type; omit it to search across all types. ' +
        'Analysis processes (ANPR) are not in the search index — list them with bw_read_metadata_tables instead. ' +
        'Prefer this tool over type-specific get/list tools whenever the object name is unknown or a pattern is given.',
      inputSchema: {
        type: 'object',
        properties: {
          search_term: {
            type: 'string',
            description: 'Search string. Wildcards supported: * matches any sequence, ? matches a single character. Example: "Z*" finds all objects whose name starts with Z.',
          },
          object_type: {
            type: 'string',
            description:
              'Optional TLOGO filter to restrict results to one object type. Common values: ADSO (aDSO), ELEM (BEx/BW query), TRFN (transformation), DTPA (DTP), IOBJ (InfoObject), TRCS (InfoSource), HCPR (CompositeProvider), RSDS (DataSource), AREA (InfoArea), RSPC (process chain). Leave empty to search all types.',
          },
          changed_from: {
            type: 'string',
            description:
              'Only objects last changed on or after this date or timestamp (ISO, UTC), e.g. "2026-01-31" or "2026-01-31T08:00:00Z". ' +
              'BW/4HANA returns transformations (TRFN) and DTPs (DTPA) whatever their change date.',
          },
          changed_to: {
            type: 'string',
            description:
              'Only objects last changed on or before this date or timestamp (ISO, UTC); a date includes the whole day. ' +
              'BW/4HANA returns transformations (TRFN) and DTPs (DTPA) whatever their change date.',
          },
        },
        required: ['search_term'],
      },
    },
    {
      name: 'bw_xref',
      description:
        'Find where-used / dependencies for a BW object. Returns all objects that reference the given object. ' +
        'Use this to find the Transformation and DTPs that reference an aDSO, or to find which DTPs depend on a Transformation. ' +
        'Every transformation and DTP hit carries its source and target (type and name) and its direction relative to the object: ' +
        'upstream (feeds it) or downstream (fed from it) — follow upstream hits hop by hop to trace a data flow back to its DataSource. ' +
        'On classic SAP BW the analysis processes that write to or read from a provider (ADSO, ODSO, CUBE, MPRO, IOBJ) are listed too, with direction. ' +
        'On every release the aggregation levels built on a provider are listed as upstream (planned values are written into the provider through them), ' +
        'and object_type=ALVL lists the InfoProvider underneath (downstream) and the planning functions on the level (upstream) next to its queries. ' +
        'Use object_type=DTPA to find the process chain(s) a DTP belongs to — this is preferred over bw_get_dtp when only the process chain is needed.',
      inputSchema: {
        type: 'object',
        properties: {
          object_type: {
            type: 'string',
            description: 'Object type: ADSO, TRFN, DTPA, IOBJ, etc.',
          },
          object_name: {
            type: 'string',
            description: 'Object name (e.g. "ADSO_NAME" or "TRFN_UUID_KEY").',
          },
          source_system: {
            type: 'string',
            description: 'Required for object_type "RSDS". Logical source system name (e.g. "LSYS_NAME"). The correct padded objectName is built automatically.',
          },
        },
        required: ['object_type', 'object_name'],
      },
    },
    {
      name: 'bw_get_adso',
      description:
        'Read an aDSO (Advanced DataStore Object) structure — fields, settings, version. ' +
        'For a planning-enabled aDSO on BW/4HANA the text output also shows the current ' +
        'runtime mode (planning or loading), which bw_set_adso_planning_mode switches.',
      inputSchema: {
        type: 'object',
        properties: {
          adso_name: {
            type: 'string',
            description: 'aDSO name (e.g. "ADSO_NAME").',
          },
          format: {
            type: 'string',
            enum: ['text', 'raw'],
            description: 'Output format. "text" (default): compact human-readable summary. "raw": raw XML from BW.',
          },
        },
        required: ['adso_name'],
      },
    },
    {
      name: 'bw_create_adso',
      description:
        'Create a new aDSO shell. ' +
        'action "from_template" (default): proposes fields/keys/settings from a template object — pass template_name. Without template_name creates an empty standard shell. ' +
        'The template can be an existing aDSO (template_type "ADSO", default) or a DataSource (template_type "RSDS"); for RSDS, source_system is required and the server proposes the DataSource fields. ' +
        'action "empty": creates a minimal empty aDSO with the given adso_type preset (no fields). ' +
        'After creation the aDSO is inactive — add fields with bw_update_adso, then call bw_activate.',
      inputSchema: {
        type: 'object',
        properties: {
          adso_name: {
            type: 'string',
            description: 'Name for the new aDSO (e.g. "ADSO_NAME").',
          },
          label: {
            type: 'string',
            description: 'Description / label for the new aDSO.',
          },
          info_area: {
            type: 'string',
            description: 'InfoArea to create the aDSO in (e.g. "AREA_NAME").',
          },
          action: {
            type: 'string',
            enum: ['from_template', 'empty'],
            description: '"from_template" (default) or "empty".',
          },
          template_name: {
            type: 'string',
            description: 'Template object to propose fields from (action "from_template" only). An aDSO name when template_type is "ADSO", or a DataSource name when template_type is "RSDS".',
          },
          template_type: {
            type: 'string',
            enum: ['ADSO', 'RSDS'],
            description: 'Type of the template object for action "from_template": "ADSO" (default) to copy from an existing aDSO, or "RSDS" to propose fields from a DataSource. When "RSDS", source_system is required.',
          },
          source_system: {
            type: 'string',
            description: 'Source system name of the DataSource. Required when template_type is "RSDS".',
          },
          adso_type: {
            type: 'string',
            enum: ['standard', 'staging_inbound_only', 'staging_compress', 'staging_reporting', 'datamart', 'direct_update'],
            description: 'aDSO type preset for action "empty" (default "standard").',
          },
          package: {
            type: 'string',
            description: 'Development package (default "$TMP").',
          },
          write_interface: {
            type: 'boolean',
            description: 'Enable write interface (pushMode="true"). Default false.',
          },
        },
        required: ['adso_name', 'label', 'info_area'],
      },
    },
    {
      name: 'bw_update_adso',
      description:
        'Add/remove fields, change aDSO type/settings, manage key fields, or update individual field properties. ' +
        'action "add_field" (default): add one or more InfoObject-backed fields — infoobject_name required. ' +
        'What an InfoObject cannot stand without comes along and is reported: the compounding parents of a characteristic and the unit InfoObject of a key figure. ' +
        'action "remove_field": removes the field from the aDSO together with everything that points at it (key, partitioning, hash key, indexes, criteria). A field other fields are compounded to, or take their unit from, is refused until those are removed too. ' +
        'action "add_pure_field": add one or more pure (non-InfoObject) fields — pass fields array with name, label, data_type, optional length/precision/scale/aggregation_behavior/is_key. ' +
        'action "update_settings": change the aDSO type, its sub-options, planning mode, write interface or data tiering — no infoobject_name needed. A type change drops what the new type cannot carry (key definition, partitioning) and says so. ' +
        'action "manage_keys": replace the complete key field list — pass key_fields array (empty = no key fields). Key fields must exist, must not aggregate and must not be key figures; compounding parents of a key field are added to the key. ' +
        'action "manage_partitions": replace the partitioning of the active table — pass partitioning with field and either ranges (static) or dynamic: true; an empty partitioning removes it. ' +
        'action "update_field_properties": modify sidDeterminationMode, aggregationBehavior, fixedCurrency/Unit, a unit/currency field reference (unit_currency_field), the field group (dimension), or descriptions of a single field — pass field_name and properties. ' +
        'action "update_structure": secondary indexes (indexes, the complete list), field groups (field_groups: add, rename, remove), changes to fields that are not based on an InfoObject (change_fields: new name, data type, length, precision, scale, conversion routine), and rules that fill fields from the data that exists (initialize_fields: a constant or another field). A renamed field keeps its data through such a rule. When the aDSO holds data, activating a document with such rules creates a remodeling request in place of converting the tables, and that request has to be executed (bw_list_remodeling_requests, bw_run_remodeling). ' +
        'Field groups: pass "dimension" on add_field/add_pure_field to place new fields in the right group straight away — a field added without it lands in the catch-all group and moving it afterwards costs a second activation. ' +
        'Returns a lock_handle that must be passed to bw_activate to complete the operation. ' +
        'Sequence: bw_update_adso → bw_activate (adso) → bw_activate (trfn) → bw_activate (each dtpa).',
      inputSchema: {
        type: 'object',
        properties: {
          adso_name: {
            type: 'string',
            description: 'aDSO name (e.g. "ADSO_NAME").',
          },
          infoobject_name: {
            type: 'string',
            description: 'InfoObject name or comma-separated list to add or remove (e.g. "IOBJ_NAME" or "IOBJ_A,IOBJ_B"). Required for add_field and remove_field.',
          },
          action: {
            type: 'string',
            enum: ['add_field', 'remove_field', 'add_pure_field', 'update_settings', 'manage_keys', 'manage_partitions', 'update_field_properties', 'update_structure'],
            description: '"add_field" (default), "remove_field", "add_pure_field", "update_settings", "manage_keys", "manage_partitions", "update_field_properties", or "update_structure".',
          },
          indexes: {
            type: 'array',
            description: 'For update_structure: the complete list of secondary indexes on the table of active data, up to 16; [] removes them. Each has fields (in index order) and optionally unique.',
            items: {
              type: 'object',
              properties: {
                fields: { type: 'array', items: { type: 'string' }, description: 'Field names of the index, in order (e.g. ["FIELD_A", "FIELD_B"]).' },
                unique: { type: 'boolean', description: 'Unique index (default false).' },
              },
              required: ['fields'],
            },
          },
          hash_fields: {
            type: 'array',
            items: { type: 'string' },
            description: 'For update_structure: the complete list of hash partitioning fields of an aDSO without a key (a data mart, or a staging aDSO with the inbound queue only); [] removes them. Refused for an aDSO with a key.',
          },
          criteria: {
            type: 'array',
            description: 'For update_structure: the complete list of criteria — per field the value or range of values the aDSO holds, which lets BW leave it out of queries asking for other values; [] removes them. Each entry names field and either value, or from and to. Values are written as a user enters them.',
            items: {
              type: 'object',
              properties: {
                field: { type: 'string', description: 'Field name (e.g. "FIELD_NAME").' },
                value: { type: 'string', description: 'A single value.' },
                from: { type: 'string', description: 'Lower end of a range.' },
                to: { type: 'string', description: 'Upper end of a range.' },
              },
              required: ['field'],
            },
          },
          field_groups: {
            type: 'object',
            description: 'For update_structure: changes to the field groups. A field is moved into a group with update_field_properties (dimension); a group that still holds fields is not removed.',
            properties: {
              add: { type: 'array', items: { type: 'object', properties: { name: { type: 'string', description: 'Group name, up to 16 characters (e.g. "GROUP_NAME").' }, description: { type: 'string' } }, required: ['name'] } },
              rename: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, new_name: { type: 'string' }, description: { type: 'string' } }, required: ['name'] } },
              remove: { type: 'array', items: { type: 'string' } },
            },
          },
          change_fields: {
            type: 'array',
            description: 'For update_structure: changes to fields that are not based on an InfoObject. A renamed field keeps its data unless keep_data is false; a rename that keeps data cannot change type or length in the same step. A longer length activates on a filled aDSO; BW refuses a changed conversion routine while the aDSO holds data.',
            items: {
              type: 'object',
              properties: {
                field: { type: 'string', description: 'Current field name (e.g. "FIELD_NAME").' },
                new_name: { type: 'string', description: 'New field name, up to 30 characters.' },
                data_type: { type: 'string', description: 'New data type (e.g. "CHAR", "NUMC", "DEC", "INT4").' },
                length: { type: 'number', description: 'New length, for types with a length.' },
                precision: { type: 'number', description: 'New precision, for DEC, CURR and QUAN.' },
                scale: { type: 'number', description: 'New scale, for DEC, CURR and QUAN.' },
                conversion_routine: { type: 'string', description: 'Conversion routine (e.g. "ALPHA"); an empty text removes it.' },
                keep_data: { type: 'boolean', description: 'Carry the data over to the new name (default true).' },
              },
              required: ['field'],
            },
          },
          initialize_fields: {
            type: 'array',
            description: 'For update_structure: how fields that are new since the last activation are filled from the data that exists. Each entry names field and exactly one of constant or from_field; remove true takes a rule back that has not been activated. A field the active aDSO already has is refused, since BW fills new fields only.',
            items: {
              type: 'object',
              properties: {
                field: { type: 'string', description: 'The field to fill (e.g. "FIELD_NAME").' },
                constant: { type: 'string', description: 'Fill every existing record with this value.' },
                from_field: { type: 'string', description: 'Fill from this other field of the aDSO.' },
                remove: { type: 'boolean', description: 'Take back the pending rule of this field.' },
              },
              required: ['field'],
            },
          },
          fields: {
            type: 'array',
            description: 'Pure field definitions for action "add_pure_field".',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', description: 'Field name (uppercase).' },
                label: { type: 'string', description: 'Field description.' },
                data_type: { type: 'string', description: 'Data type (user-facing names). Fixed length, do not pass length: INT1, INT2, INT4, INT8, FLTP, DATS, TIMS, LANG, CUKY, UNIT, DF16_RAW. No length: CURR, QUAN, STRING, RAWSTRING. User-defined length: CHAR, NUMC, RAW, SSTRING. User-defined length+precision: DEC. Precision only: DF16_DEC, DF34_DEC. Fixed length: D16N (16), D34N (34).' },
                length: { type: 'number', description: 'Length for character types (CHAR, NUMC).' },
                precision: { type: 'number', description: 'Total digits. For DEC (required) and, optionally, for CURR/QUAN (total length, default 17 when only scale is given).' },
                scale: { type: 'number', description: 'Decimal places. Required for CURR/QUAN (> 0 — BW rejects scale 0) and used for DEC. Emitted as the XML scale attribute.' },
                aggregation_behavior: { type: 'string', enum: ['SUM', 'MIN', 'MAX', 'AVG', 'LAST', 'NONE'], description: 'Aggregation (default SUM for numeric types). Use NONE for no aggregation.' },
                is_key: { type: 'boolean', description: 'If true, the field also becomes a key field. A key field does not aggregate: a numeric key field is written with aggregation NONE.' },
                dimension: { type: 'string', description: 'Field group ("Feldgruppe") to place the field in, given as the bare group name — e.g. "__KEYFIGURES" for the key figure group or "ALL" for the catch-all. Must be a group the aDSO declares; an unknown name is rejected with the declared groups listed rather than silently falling back. Read the current assignment from the DIM column of bw_get_adso.' },
              },
              required: ['name', 'label', 'data_type'],
            },
          },
          field_name: {
            type: 'string',
            description: 'Field name to modify (only for action "update_field_properties"), e.g. "FIELD_NAME" or "AMOUNT_P".',
          },
          properties: {
            type: 'object',
            description: 'Field properties to update (only for action "update_field_properties").',
            properties: {
              sid_determination_mode: {
                type: 'string',
                enum: ['N', 'R', 'S', 'M'],
                description: 'Master data check mode (InfoObject-backed fields only). N=none, R=reporting only, S=load/activate, M=load+SID. New fields get the default of their InfoObject type (S for characteristics, N for key figures and attribute-only characteristics). Which modes are offered depends on the InfoObject and the aDSO type; a mode that is not offered is refused with the offered ones listed.',
              },
              local_description: {
                description: 'Local description override (InfoObject-backed). String to override, null to clear (revert to InfoObject text).',
              },
              aggregation_behavior: {
                type: 'string',
                enum: ['SUM', 'MIN', 'MAX', 'AVG', 'LAST', 'NONE'],
                description: 'Aggregation behavior (pure fields only). Use NONE for no aggregation. A key field or the partitioning field cannot aggregate.',
              },
              fixed_currency: {
                description: 'Fixed currency code (pure CURR fields). String to set, null to switch to dynamic currency.',
              },
              fixed_unit: {
                description: 'Fixed unit of measure (pure QUAN fields). String to set, null to switch to dynamic unit.',
              },
              unit_currency_field: {
                description:
                  'Unit/currency FIELD reference for a pure QUAN/CURR field: the name of another field in the same aDSO ' +
                  'that supplies the unit or currency (sets <unitCurrencyElement>#///FIELD</unitCurrencyElement>). ' +
                  'Use this instead of fixed_unit/fixed_currency to fill the unit/currency dynamically from a field ' +
                  '(the referenced field must be a UNIT or CUKY field). Any fixed_unit/fixed_currency is removed. ' +
                  'null removes the reference. Example: on "QUANTITY" set unit_currency_field="QUANTITYUNIT".',
              },
              description: {
                type: 'string',
                description: 'Description label for pure fields (sets <localProperties><descriptions label="..."/>).',
              },
              dimension: {
                type: 'string',
                description: 'Field group ("Feldgruppe") to place the field in, given as the bare group name — e.g. "__KEYFIGURES" for the key figure group or "ALL" for the catch-all. Must be a group the aDSO declares; an unknown name is rejected with the declared groups listed rather than silently falling back. Read the current assignment from the DIM column of bw_get_adso. Moves the field between groups without touching any other property.',
              },
            },
          },
          key_fields: {
            type: 'array',
            items: { type: 'string' },
            description: 'List of field names that should be key fields (only for action "manage_keys"). Empty array removes all key fields.',
          },
          settings: {
            type: 'object',
            description: 'Settings to apply (only for action "update_settings").',
            properties: {
              adso_type: {
                type: 'string',
                enum: ['standard', 'staging_inbound_only', 'staging_compress', 'staging_reporting', 'datamart', 'direct_update'],
                description: 'aDSO modeling type. Written as a whole: the flags of the previous type are reset. A data mart and the staging types without active data have no key definition, an inbound-only aDSO no partitioning either — both are removed on the change and reported.',
              },
              write_changelog: { type: 'boolean', description: 'Write change log (standard type only; default true when the type changes to standard).' },
              snap_shot_scenario: { type: 'boolean', description: 'Snapshot support (standard type only; needs the change log and excludes unique_data_records).' },
              unique_data_records: { type: 'boolean', description: 'Unique records (standard type only; excludes snap_shot_scenario).' },
              memory_optimized_key: { type: 'boolean', description: 'Memory-optimized primary key structure of the active table.' },
              suppress_compound_index: { type: 'boolean', description: 'Suppress the index structures for compounded characteristics.' },
              expected_row_count: { type: 'number', description: 'Expected number of rows in the largest table; 0 clears it. Not with data tiering per partition (HWP).' },
              external_hana_view: { type: 'boolean', description: 'Generate an external SAP HANA view for the aDSO.' },
              log_read_access: { type: 'boolean', description: 'Log the output of read access.' },
              odata: { type: 'boolean', description: 'Generate an OData service for the aDSO.' },
              planning_mode: { type: 'boolean', description: 'Planning enabled.' },
              write_interface: { type: 'boolean', description: 'Enable or disable write interface (pushMode).' },
              temperature_schema: {
                type: 'string',
                enum: ['HO', 'WO', 'HWO', 'HWP'],
                description: 'Data tiering of the aDSO: "HO" hot only (default), "WO" warm only, "HWO" hot and warm chosen for the whole object, "HWP" hot and warm chosen per partition (needs a partitioning). Warm storage needs an aDSO with active data or direct update and a system with a warm store.',
              },
              label: { type: 'string', description: 'aDSO description text.' },
            },
          },
          partitioning: {
            type: 'object',
            description: 'Partitioning to write (only for action "manage_partitions"). Replaces the existing partitioning; pass an empty object to remove it.',
            properties: {
              field: {
                type: 'string',
                description: 'Field the partitions are defined on, e.g. "FIELD_NAME". Must be a key field (any characteristic field in a data mart) and must not be a key figure.',
              },
              ranges: {
                type: 'array',
                description: 'Static range partitions in the order they are numbered. Bounds are values of the field in internal format (a month as "202601", a date as "20260131"); a classic BW release takes them in external format instead and says so when a bound is refused. A partition covers [low, high): the upper bound is exclusive, so the next partition starts at the previous upper bound. Overlapping ranges are refused.',
                items: {
                  type: 'object',
                  properties: {
                    low: { type: 'string', description: 'Lower bound of the partition.' },
                    high: { type: 'string', description: 'Upper bound of the partition.' },
                  },
                  required: ['low', 'high'],
                },
              },
              dynamic: {
                type: 'boolean',
                description: 'true lets the server create partitions as data arrives, instead of ranges. Needs a calendar or fiscal time characteristic or a field of type DATS, and is not available for direct update.',
              },
              granularity: {
                type: 'string',
                enum: ['0CALDAY', '0CALWEEK', '0CALMONTH', '0CALQUARTER', '0CALYEAR', '0FISCPER', '0FISCYEAR', '0FISCWEEK', '0FISCQRT'],
                description: 'Granularity of dynamic partitions. Which ones are offered depends on the field (a month field offers month, quarter and year); the default is the year, or the week for week fields.',
              },
            },
          },
          dimension: {
            type: 'string',
            description: 'Field group ("Feldgruppe") to place the field in, given as the bare group name — e.g. "__KEYFIGURES" for the key figure group or "ALL" for the catch-all. Must be a group the aDSO declares; an unknown name is rejected with the declared groups listed rather than silently falling back. Read the current assignment from the DIM column of bw_get_adso. Applies to every field added by this call (action "add_field").',
          },
          transport: {
            type: 'string',
            description: 'Transport request number (e.g. DEVK900123). Only required if the BW system requires transport assignment.',
          },
        },
        required: ['adso_name'],
      },
    },
    {
      name: 'bw_create_infoobject',
      description:
        'Create a new InfoObject — Characteristic (CHA) or Key Figure (KYF) — inactive. ' +
        'Sequence: lock → POST create → unlock. ' +
        'After creation call bw_activate with object_type "iobj" to activate.',
      inputSchema: {
        type: 'object',
        properties: {
          infoobject_type: {
            type: 'string',
            enum: ['CHA', 'KYF', 'UNI', 'XXL'],
            description: 'InfoObject type: CHA (Characteristic), KYF (Key Figure), UNI (unit or currency InfoObject) or XXL (long text or binary content, used as XXL attribute). Default "CHA".',
          },
          unit_type: {
            type: 'string',
            enum: ['currency', 'unit'],
            description: 'UNI only: "currency" (default) or "unit" (unit of measure).',
          },
          xxl_data_type: {
            type: 'string',
            enum: ['STRG', 'SSTR', 'RSTR'],
            description: 'XXL only: STRG (string, default), SSTR (short string) or RSTR (raw string).',
          },
          mime_type: {
            type: 'string',
            description: 'XXL only: MIME type of the content of a raw string (e.g. "application/pdf").',
          },
          name: {
            type: 'string',
            description: 'InfoObject name, max 9 characters (e.g. "IOBJ_NAME").',
          },
          info_area: {
            type: 'string',
            description: 'InfoArea to assign the InfoObject to (e.g. "AREA_NAME").',
          },
          description: {
            type: 'string',
            description: 'Short and long description text.',
          },
          // CHA-specific
          data_type: {
            type: 'string',
            enum: ['CHAR', 'NUMC', 'DATS', 'TIMS', 'SNUMC'],
            description: 'Characteristic: ABAP data type. Default "CHAR".',
          },
          length: {
            type: 'number',
            description: 'Characteristic: Field length. Default 10.',
          },
          conversion_routine: {
            type: 'string',
            description: 'Characteristic: Conversion routine (e.g. "ALPHA"). Default "ALPHA" for CHAR/NUMC, "" for others.',
          },
          with_master_data: {
            type: 'boolean',
            description: 'Characteristic: Generate master data tables. Default false.',
          },
          with_texts: {
            type: 'boolean',
            description: 'Characteristic: Generate text tables. Default false.',
          },
          lower_case: {
            type: 'boolean',
            description:
              'Characteristic: Allow lower case letters (RSDCHABAS-LOWERCASE). Default false. ' +
              'Set true for characteristics whose values may contain lower case letters or ' +
              'characters outside the permitted character set (RSKC), such as umlauts — the flag ' +
              'switches off that check for this characteristic. Without it, a load carrying such ' +
              'values is accepted but fails later during request activation.',
          },
          referenced_infoobject: {
            type: 'string',
            description: 'Characteristic: create it as a reference to this active characteristic (e.g. "IOBJ_NAME"). ' +
              'Data type, length, conversion routine, lowercase handling, master data and texts come from the referenced ' +
              'characteristic: leave data_type, length, conversion_routine, lower_case, with_master_data and with_texts out ' +
              '(a value that differs is refused). The referenced characteristic must not be a reference itself.',
          },
          compound_infoobjects: {
            type: 'array',
            items: { type: 'string' },
            description: 'Technical names of the compound parent InfoObjects, in order. CHA only. Example: ["COMPND_IOBJ_NAME"].',
          },
          // KYF-specific
          object_specific_data_type: {
            type: 'string',
            enum: ['DEC', 'CURR', 'FLTP', 'QUAN', 'DATS', 'INT4', 'INT8', 'TIMS'],
            description: 'Key figure: Data type. Default "DEC". keyfigureType and semantics are derived automatically.',
          },
          aggregation_type: {
            type: 'string',
            enum: ['SUM', 'MAX', 'MIN'],
            description: 'Key figure: Aggregation type. Default "SUM".',
          },
          fixed_unit: {
            type: 'string',
            description:
              'Fixed unit of measure for QUAN key figures (e.g. "KWH", "M3"). A QUAN key figure needs either this or unit_currency_infoobject.',
          },
          fixed_currency: {
            type: 'string',
            description:
              'Fixed currency for CURR key figures (e.g. "EUR"). A CURR key figure needs either this or unit_currency_infoobject.',
          },
          unit_currency_infoobject: {
            type: 'string',
            description:
              'Key figure: Unit characteristic that supplies the unit or currency per record, instead of a fixed one ' +
              '(e.g. "0CURRENCY" for a CURR key figure, "0UNIT" for a QUAN key figure). Excludes fixed_unit/fixed_currency.',
          },
          // common
          package: {
            type: 'string',
            description: 'Development package. Default "$TMP".',
          },
          transport: {
            type: 'string',
            description: 'Transport request number (e.g. DEVK900123). Only required if the BW system requires transport assignment.',
          },
        },
        required: ['name', 'info_area', 'description'],
      },
    },
    {
      name: 'bw_create_infoarea',
      description:
        'Create a new InfoArea. The InfoArea is immediately active after creation — no activation step needed.',
      inputSchema: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: 'InfoArea name, max 12 characters (e.g. "AREA_NAME").',
          },
          parent_info_area: {
            type: 'string',
            description: 'Parent InfoArea name. Omit to create at root level.',
          },
          description: {
            type: 'string',
            description: 'Description text for the InfoArea.',
          },
          package: {
            type: 'string',
            description: 'Development package. Default "$TMP".',
          },
        },
        required: ['name'],
      },
    },
    {
      name: 'bw_create_transformation',
      description:
        'Create a new Transformation between two BW objects (aDSO, DataSource, InfoSource, etc.). ' +
        'The Transformation name is server-generated (32-char UUID-like key). ' +
        'Created inactive — call bw_activate with object_type "trfn" afterwards, or pass activate: true. ' +
        'In a transportable package pass the transport request.',
      inputSchema: {
        type: 'object',
        properties: {
          source_object_type: {
            type: 'string',
            description: 'Source object type. Valid values: HCPR (CompositeProvider), ADSO (aDSO), RSDS (DataSource — requires source_system), HAAP (HANA Analysis Process), IOBJ (InfoObject), TRCS (InfoSource), ELEM (query released as an InfoProvider; source_object_name is the technical name of the query, the target is an Open Hub Destination).',
          },
          source_object_name: {
            type: 'string',
            description: 'Technical name of the source object.',
          },
          target_object_type: {
            type: 'string',
            description: 'Target object type. Valid values: ADSO (aDSO), IOBJ (InfoObject), TRCS (InfoSource), DEST (Open Hub Destination).',
          },
          target_object_name: {
            type: 'string',
            description: 'Technical name of the target object.',
          },
          package: {
            type: 'string',
            description: 'Development package. Default "$TMP".',
          },
          source_system: {
            type: 'string',
            description: 'Source system name. Required when source_object_type is RSDS (DataSource).',
          },
          copy_from_transformation: {
            type: 'string',
            description: 'Technical name of an existing Transformation to copy rules from.',
          },
          source_object_subtype: {
            type: 'string',
            description: 'InfoObject sub-type of the source. Only applies when source_object_type is IOBJ. Valid values: TEXT (text table), ATTR (attributes / master data), HIER (hierarchy).',
          },
          target_object_subtype: {
            type: 'string',
            description: 'InfoObject sub-type of the target. Only applies when target_object_type is IOBJ. Valid values: TEXT (text table), ATTR (attributes / master data), HIER (hierarchy).',
          },
          transport: {
            type: 'string',
            description: 'Transport request (e.g. "DEVK900123") to record the transformation on. Needed for a transportable package; with "activate" it is passed to the activation as well.',
          },
          activate: {
            type: 'boolean',
            description: 'Activate the transformation in the same call (default false). The answer then carries the activation messages, and success reflects the activation.',
          },
        },
        required: ['source_object_type', 'source_object_name', 'target_object_type', 'target_object_name'],
      },
    },
    {
      name: 'bw_move_object',
      description:
        'Move a BW object (aDSO, InfoObject, InfoArea, …) to a different InfoArea. ' +
        'Single POST operation — no lock/unlock needed. ' +
        'To put an InfoArea at the top level of the tree, move it with position "before" next to an InfoArea that is already there — bw_list_contents with path "/" lists them. An InfoArea can also be created at the top level directly (bw_create_infoarea without a parent); other objects always belong to an InfoArea.',
      inputSchema: {
        type: 'object',
        properties: {
          object_type: {
            type: 'string',
            description: 'BW object type URL segment (e.g. "adso", "iobj", "area").',
          },
          object_name: {
            type: 'string',
            description: 'Technical name of the object to move (e.g. "OBJECT_NAME").',
          },
          target_info_area: {
            type: 'string',
            description: 'Technical name of the target InfoArea (e.g. "AREA_NAME").',
          },
          position: {
            type: 'string',
            enum: ['child', 'before'],
            description: '"child" (default): into the target InfoArea. "before": an InfoArea only — placed before the target on its level, so it gets the same parent; with a top-level target it moves to the top level.',
          },
        },
        required: ['object_type', 'object_name', 'target_info_area'],
      },
    },
    {
      name: 'bw_change_package',
      description:
        'Assign an existing BW object to a different package (Development Class) and record the change on a transport request. ' +
        'Single write, no activation and no version change: this is a pure TADIR/transport assignment, so an active object stays active and no re-activation is required (verified for ADSO, TRFN, DTPA). Do not re-activate a TRFN afterwards — an activation with a stale lock can regenerate the AMDP method body. ' +
        'For object_type "RSDS" (DataSource) source_system is mandatory — the key is compound and the package change is verified by re-reading the DataSource. ' +
        'Verified for TRFN and RSDS; other TLOGO types use the same mechanism but are not trace-verified.',
      inputSchema: {
        type: 'object',
        properties: {
          object_name: {
            type: 'string',
            description: 'Technical name of the object to reassign (e.g. "OBJECT_NAME").',
          },
          object_type: {
            type: 'string',
            description: 'BW object type / TLOGO, e.g. "TRFN", "ADSO", "IOBJ", "TRCS", "RSDS", "HCPR".',
          },
          package: {
            type: 'string',
            description: 'Target package / Development Class (e.g. "Z_PACKAGE").',
          },
          transport: {
            type: 'string',
            description: 'Transport request number (e.g. DEVK900123). Required on systems with transport obligation.',
          },
          source_system: {
            type: 'string',
            description: 'Source system — required only for object_type "RSDS" (a DataSource is identified by DataSource name plus source system).',
          },
        },
        required: ['object_name', 'object_type', 'package'],
      },
    },
    {
      name: 'bw_list_changeable_transports',
      description:
        'List transport requests and their tasks via the BW transport state (cto/check). ' +
        'Defaults to the caller\'s modifiable requests. Use this to find an open request to assign an object to.',
      inputSchema: {
        type: 'object',
        properties: {
          own_only: {
            type: 'boolean',
            description: 'Only the caller\'s own requests (default true). false widens to all users.',
          },
          modifiable_only: {
            type: 'boolean',
            description: 'Only modifiable requests, i.e. status "D" (default true). false also returns released requests.',
          },
          include_objects: {
            type: 'boolean',
            description: 'Include the objects contained in each task (default false).',
          },
        },
      },
    },
    {
      name: 'bw_get_infoobject',
      description:
        'Read an InfoObject definition (must already exist in the system). Returns the full XML including data type, length, conversion routine, and descriptions.',
      inputSchema: {
        type: 'object',
        properties: {
          infoobject_name: {
            type: 'string',
            description: 'InfoObject name (e.g. "IOBJ_NAME").',
          },
        },
        required: ['infoobject_name'],
      },
    },
    {
      name: 'bw_update_infoobject',
      description:
        'Update an InfoObject. Characteristic: description, data type, length, conversion routine, compounding, the lower case, high cardinality, authorization and attribute-only switches, display and filter value settings, master data, text and hierarchy properties, the attribute list and the XXL attributes. ' +
        'Key Figure: key figure type (e.g. number to amount), aggregation, exception aggregation with its reference characteristic, data type, high precision, decimal places and scaling, unit or currency. Only what is passed changes; a value that does not apply to the InfoObject is refused before anything is written. ' +
        'Supplying attributes replaces all existing ones (pass an empty array to remove all); omitting them leaves the list untouched. ' +
        'An attribute can be any characteristic, time characteristic, unit or key figure; the compounding parents of an attribute and the unit InfoObject of a key figure attribute come along and are reported. ' +
        'Also supports Key Figure (KYF) updates: set fixed_unit or fixed_currency, or unit_currency_infoobject to take the unit/currency from a unit characteristic. ' +
        'Sequence: lock → GET → PUT → activate → unlock — all in one call. When the activation is refused the answer says so with the server messages: the change then sits in the inactive version and the active one is unchanged.',
      inputSchema: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: 'InfoObject name (e.g. "IOBJ_NAME").',
          },
          description: {
            type: 'string',
            description: 'New short and long description text. Omit to keep existing.',
          },
          lower_case: {
            type: 'boolean',
            description:
              'Characteristic: Allow lower case letters (RSDCHABAS-LOWERCASE). Omit to keep existing. ' +
              'Set true for characteristics whose values may contain lower case letters or characters ' +
              'outside the permitted character set (RSKC), such as umlauts. Changing the flag on a ' +
              'characteristic already used by a provider that holds data is accepted; a load that ' +
              'failed activation on such a value can then simply be activated again.',
          },
          transport: {
            type: 'string',
            description: 'Workbench transport order number (e.g. "DEVK900000"). Required when object is in a non-local package.',
          },
          fixed_unit: {
            type: 'string',
            description: 'Key figure: Fixed unit of measure (e.g. "KWH", "M3"). Quantity key figures only; with key_figure_type "quantity" for any other key figure.',
          },
          fixed_currency: {
            type: 'string',
            description: 'Key figure: Fixed currency (e.g. "EUR"). Amount key figures only; with key_figure_type "amount" for any other key figure.',
          },
          unit_currency_infoobject: {
            type: 'string',
            description:
              'Key figure: Unit characteristic that supplies the unit or currency per record (e.g. "0CURRENCY", "0UNIT"). ' +
              'Replaces a fixed unit/currency; excludes fixed_unit/fixed_currency.',
          },
          with_master_data: {
            type: 'boolean',
            description: 'Characteristic: Characteristic has master data (attributes). Switched on automatically with the first attribute; switching it off needs attributes: [] in the same call.',
          },
          with_texts: {
            type: 'boolean',
            description: 'Characteristic: Characteristic has texts. Switching texts on selects the short text unless a text length is given.',
          },
          short_text: { type: 'boolean', description: 'Characteristic: Short text (20 characters) exists.' },
          medium_text: { type: 'boolean', description: 'Characteristic: Medium text (40 characters) exists.' },
          long_text: { type: 'boolean', description: 'Characteristic: Long text (60 characters) exists.' },
          extra_long_text: { type: 'boolean', description: 'Characteristic: Long text is extra long (1333 characters); needs long_text.' },
          texts_language_dependent: { type: 'boolean', description: 'Characteristic: Texts are language-dependent.' },
          texts_time_dependent: { type: 'boolean', description: 'Characteristic: Texts are time-dependent.' },
          with_hierarchies: {
            type: 'boolean',
            description: 'Characteristic: Characteristic can have hierarchies. Needed before a hierarchy can be created for it.',
          },
          hierarchy_version_dependent: { type: 'boolean', description: 'Characteristic: Hierarchies are version-dependent.' },
          hierarchy_time_dependency: {
            type: 'string',
            enum: ['none', 'entire_hierarchy', 'structure'],
            description: 'Characteristic: Time dependency of the hierarchies: "none", "entire_hierarchy" (each hierarchy has a validity period) or "structure" (the nodes have validity periods).',
          },
          hierarchy_intervals: { type: 'boolean', description: 'Characteristic: Intervals are permitted in hierarchies.' },
          hierarchy_reverse_sign: { type: 'boolean', description: 'Characteristic: The sign of nodes can be reversed.' },
          data_type: {
            type: 'string',
            description: 'Data type. CHA: CHAR, NUMC, DATS, TIMS and the other characteristic types. KYF: one of the two types of its key figure type (amount CURR/FLTP, quantity QUAN/FLTP, number DEC/FLTP, integer INT4/INT8, date DEC/DATS, time DEC/TIMS). Whether existing data allows the change is decided by the activation.',
          },
          key_figure_type: {
            type: 'string',
            enum: ['amount', 'quantity', 'number', 'integer', 'date', 'time'],
            description:
              'Key figure: Changes the key figure type. The data type follows (amount CURR, quantity QUAN, number DEC, integer INT4, date DATS, time TIMS) unless data_type is passed; FLTP stays FLTP where the new type has it. ' +
              'A fixed currency or unit is dropped, as is the unit characteristic when the new type is neither amount nor quantity. ' +
              'Changing to amount needs fixed_currency or unit_currency_infoobject in the same call, to quantity fixed_unit or unit_currency_infoobject; date and time need aggregation MIN or MAX. ' +
              'Whether existing data allows the change is decided by the activation.',
          },
          length: { type: 'number', description: 'Characteristic: Length, 1 to 250. The output length follows a longer length.' },
          output_length: { type: 'number', description: 'Characteristic: Output length, 0 to 250. BW derives it for some data types; the answer says when it kept another value.' },
          conversion_routine: { type: 'string', description: 'Characteristic: Conversion routine (e.g. "ALPHA"); an empty text removes it.' },
          compound_infoobjects: {
            type: 'array',
            items: { type: 'string' },
            description: 'Characteristic: The complete list of compounding parents in order (e.g. ["PARENT_IOBJ"]); [] removes the compounding. Parents are characteristics that are not attribute-only.',
          },
          high_cardinality: { type: 'boolean', description: 'Characteristic: High cardinality: no SID table for the values.' },
          authorization_relevant: { type: 'boolean', description: 'Characteristic: Relevant for the analysis authorization check.' },
          attribute_only: { type: 'boolean', description: 'The InfoObject can only be used as an attribute, not in a provider on its own.' },
          usable_as_infoprovider: { type: 'boolean', description: 'Characteristic: The characteristic is offered as a provider of its own — for queries and as an input of a CompositeProvider. Needs master data.' },
          display: {
            type: 'string',
            enum: ['key_and_text', 'text', 'key', 'text_and_key', 'long_text', 'medium_text', 'no_display', 'short_text'],
            description: 'Characteristic: How the characteristic is shown in a query by default. BW falls back to the key when the characteristic has no texts.',
          },
          filter_values_query_definition: {
            type: 'string',
            enum: ['master_data', 'infoprovider'],
            description: 'Characteristic: Where the filter values come from when a query is defined.',
          },
          filter_values_query_execution: {
            type: 'string',
            enum: ['navigation', 'infoprovider', 'master_data'],
            description: 'Characteristic: Where the filter values come from when a query runs.',
          },
          filter_value_display: {
            type: 'string',
            enum: ['without_values', 'with_values', 'field_only', 'with_input_help', 'radio_button', 'dropdown_box', 'combo_box', 'input_help_only', 'checkboxes'],
            description: 'Characteristic: How filter values are offered while a query runs.',
          },
          xxl_attributes: {
            type: 'array',
            items: { type: 'string' },
            description: 'Characteristic: The complete list of XXL attributes (XXL InfoObjects holding long text or binary content per value); [] removes them. Needs master data.',
          },
          aggregation: {
            type: 'string',
            enum: ['SUM', 'MIN', 'MAX', 'NO2'],
            description: 'Key figure: Standard aggregation; NO2 means no aggregation. A date or time key figure only takes MIN or MAX.',
          },
          exception_aggregation: {
            type: 'string',
            description: 'Key figure: Aggregation along the reference characteristic, different from the standard aggregation (e.g. "LAS", "FIR", "AVG", "AV0", "CNT", "MAX"), or "none" to remove it. Not with aggregation NO2.',
          },
          exception_aggregation_reference: {
            type: 'string',
            description: 'Key figure: The characteristic the exception aggregation runs along (e.g. "TIME_CHARACTERISTIC").',
          },
          high_precision: { type: 'boolean', description: 'Key figure: High precision; for the data types CURR, QUAN and DEC.' },
          decimal_places: { description: 'Key figure: Decimal places shown, 0 to 9, or "default". Not for date and time key figures.' },
          display_scaling: { description: 'Key figure: Scaling of the displayed value as a power of ten, 0 (in 1) to 9, or "default". Not for date and time key figures.' },
          attributes: {
            type: 'array',
            description: 'New attribute list, replacing all existing ones. Pass [] to remove all attributes; omit to leave them unchanged.',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', description: 'Technical name of the referenced InfoObject (e.g. "ATTR_IOBJ_NAME").' },
                type: { type: 'string', enum: ['DIS', 'NAV'], description: 'Attribute type: DIS (Display) or NAV (Navigation). Only a characteristic or time characteristic that is not attribute-only can navigate; key figures and units are display attributes.' },
                time_dependent: { type: 'boolean', description: 'Time-dependent attribute, display or navigation (default false).' },
                display_in_query: { type: 'boolean', description: 'Display in query (default true).' },
                use_text_of_original_characteristic: { type: 'boolean', description: 'Navigation attributes: use the text of the original characteristic (default true).' },
                navigation_description: { type: 'string', description: 'Navigation attributes: a description of its own in place of the text of the characteristic.' },
                navigation_short_description: { type: 'string', description: 'Navigation attributes: a short description of its own, up to 20 characters.' },
                authorization_relevant: { type: 'boolean', description: 'Navigation attributes: relevant for the authorization check.' },
                f4_help_order: { type: 'number', description: 'Position of the attribute in the value help (1 to 99); 0 leaves it out.' },
              },
              required: ['name', 'type'],
            },
          },
        },
        required: ['name'],
      },
    },
    {
      name: 'bw_get_transformation',
      description:
        'Read a Transformation structure — source/target segments, mapping rules. ' +
        'Transformation names are UUID-like generated keys (e.g. "TRFN_UUID_KEY"). ' +
        'Use bw_xref on the aDSO to find the transformation name.',
      inputSchema: {
        type: 'object',
        properties: {
          transformation_name: {
            type: 'string',
            description: 'Transformation name (UUID-like key, e.g. "TRFN_UUID_KEY").',
          },
          format: {
            type: 'string',
            enum: ['text', 'raw'],
            description: 'Output format. "text" (default): compact human-readable summary. "raw": raw XML from BW.',
          },
        },
        required: ['transformation_name'],
      },
    },
    {
      name: 'bw_update_transformation',
      description:
        'Map a source field to a target field in a Transformation, or change the type of the rule of a field — direct, time conversion, routine, formula, constant, lookup, or no mapping — from whatever type it has now, as the rule editor of the modeling tools does. ' +
        'rule_type="direct" (default): maps the source field directly (StepDirect). A target that is a time characteristic gets a time conversion (StepTime) instead, the only assignment the modeling tools offer there. ' +
        'rule_type="time": a time conversion into a time characteristic (StepTime), e.g. a month derived from a day; refused for a target that is not a time characteristic. Whether the two time characteristics convert into each other is checked by the server on activation. ' +
        'rule_type="routine": converts the rule to a StepRoutine (AMDP field routine) from any type. Every source field the rule has stays and is wired into the routine; source_field and additional_source_fields add further ones. A rule without any source needs source_field. A rule that already is a routine keeps its class and method, so this also adds source fields to an existing routine. ' +
        'rule_type="formula": writes the rule as StepFormula whatever step type it has now, including an existing formula rule whose text is to be changed — no ABAP class generated, BW evaluates the formula natively. ' +
        'Every operand of the expression is registered as a source of the rule, so a formula over several source fields works; the operands are read out of the formula and need not be listed. ' +
        'rule_type="odq_mode": derives the record mode from the change mode and entity counter fields an ODP DataSource delivers (StepODQMode), the rule the server proposes for such a source; for the record mode target only, and refused when the source lacks one of the two fields. ' +
        'rule_type="constant": sets a fixed constant value on the target field from any rule type — no source field needed, source_field is ignored. ' +
        'rule_type="no_update": removes the mapping. A key field becomes StepInitial (filled with its initial value), any other field StepNoUpdate — the only reset the modeling tools offer for either kind. ' +
        'A rule that maps a key figure together with its unit or currency keeps the unit half when the type of the key figure changes; the unit half itself is changed through the key figure. A rule with a currency or unit conversion step is refused until the conversion is removed. ' +
        'A field that had no mapping and gets one is added to the field list of the END routine, when there is one. ' +
        'rule_type="direct" with unit_source_field set: creates a COMBINED key-figure + unit/currency ' +
        'direct rule (multi-source/target) — maps a quantity together with its unit (or an amount with ' +
        'its currency) in one rule, as the Eclipse rule editor shows it. ' +
        'A rule on a key figure with a currency or unit takes the value over unconverted unless conversion is set. ' +
        'aggregation sets how the rule aggregates into a target key figure (SUM, MOV, MIN, MAX, NOP), alone or with a rule change. ' +
        'Returns a lock_handle for bw_activate.',
      inputSchema: {
        type: 'object',
        properties: {
          transformation_name: {
            type: 'string',
            description: 'Transformation name (UUID-like key).',
          },
          source_field: {
            type: 'string',
            description:
              'Source field name in the source segment (e.g. "FIELD_NAME"). ' +
              'Required for rule_type="direct" and "time" if the existing rule has no source mapping. ' +
              'Also required for routine/formula when the rule has no source field yet. ' +
              'For rule_type="lookup" it feeds the InfoObject read from, or the one key field no source field is named for.',
          },
          target_infoobject: {
            type: 'string',
            description: 'Target InfoObject name in the target segment (e.g. "IOBJ_NAME").',
          },
          rule_type: {
            type: 'string',
            enum: ['direct', 'time', 'routine', 'formula', 'constant', 'lookup', 'no_update', 'odq_mode'],
            description:
              'Rule type to assign. "direct" (default): maps the source field directly (StepDirect); a time characteristic target gets StepTime instead. ' +
              '"time": time conversion into a time characteristic (StepTime). ' +
              '"routine": converts the rule to an AMDP field routine (StepRoutine) from any type, keeping its source fields — the server generates the ABAP class automatically. ' +
              '"formula": writes the rule as a formula rule (StepFormula) — requires the formula parameter; also used to change the formula text of an existing formula rule. ' +
              '"constant": sets a fixed constant value (StepConstant) from any type — requires the constant_value parameter, source_field is ignored. ' +
              '"lookup": converts the rule to a StepRead (Lookup) rule — requires lookup_object and lookup_object_type. ' +
              '"no_update": removes the mapping — StepInitial for a key field, StepNoUpdate for any other. ' +
              '"odq_mode": derives the record mode target from the ODP change mode and entity counter fields of the source (StepODQMode) — no source_field needed. ' +
              'IMPORTANT: AMDP SQLSCRIPT methods only allow ASCII 7-bit characters — no German umlauts or special symbols in code or comments.',
          },
          formula: {
            type: 'string',
            description:
              'Formula expression for rule_type="formula" (required). ' +
              'Source fields are referenced by their technical field name: use /BIC/FIELDNAME for custom InfoObjects (e.g. "/BIC/FIELD_NAME + 10"), ' +
              'or the direct field name for standard InfoObjects. ' +
              'Operators: +, -, *, /. Functions: IF, ABS, CONCATENATE, DATE_YEAR, etc. ' +
              'Comparison operators < > <= >= <> are supported (escaping is handled automatically, in either spelling). ' +
              'Every operand of the expression is wired up as a source of the rule; operands that name a source-segment ' +
              'field are recognised in the expression itself, so a multi-operand formula works without listing them.',
          },
          constant_value: {
            type: 'string',
            description:
              'Constant value for rule_type="constant" (required). ' +
              'The value is written as-is into the target field during data loading. ' +
              'Example: "X" for a flag field, "USD" for a currency field.',
          },
          lookup_object: {
            type: 'string',
            description: 'Name of the InfoObject or aDSO to read from. Required for rule_type="lookup".',
          },
          lookup_object_type: {
            type: 'string',
            enum: ['IOBJ', 'ADSO'],
            description:
              'Type of the lookup object. "IOBJ" for InfoObject, "ADSO" for aDSO. Required for rule_type="lookup". ' +
              'An aDSO can be read from only with direct update, or with activation and a change log; any other aDSO is refused before anything is written.',
          },
          lookup_key_mapping: {
            type: 'object',
            additionalProperties: { type: 'string' },
            description:
              'For rule_type="lookup": which source field feeds each key field of the lookup object (key field → source field), ' +
              'e.g. {"KEY_FIELD": "SOURCE_FIELD"}. A key field whose name exists in the source segment takes that field on its own; ' +
              'source_field alone feeds the InfoObject itself or the one key that is still open. Every key field must end up with a source, ' +
              'or the rule does not activate.',
          },
          rule_group: {
            type: 'string',
            description:
              'The rule group whose rule is changed, by its description or id; omitted: the standard group. Rule groups are added with bw_update_transformation_rule_group. ' +
              'A field that still follows the standard group in that group gets a rule of its own by this change.',
          },
          lookup_time_dependency: {
            type: 'string',
            enum: ['current_date', 'constant_date', 'start', 'end'],
            description:
              'For rule_type="lookup" into an InfoObject with time-dependent attributes: the key date the attribute is read for. ' +
              '"current_date" (default for such an InfoObject): the date of the load. "constant_date": a fixed date, given in lookup_time_value. ' +
              '"start" / "end": the date comes from the record — lookup_time_value names the source field that holds it, which becomes a further input of the rule. ' +
              'Refused for a lookup object without time-dependent attributes.',
          },
          lookup_time_value: {
            type: 'string',
            description:
              'For lookup_time_dependency "constant_date": the date as YYYYMMDD. For "start" and "end": the source field that holds the date (e.g. "DATE_FIELD").',
          },
          lookup_error_handling: {
            type: 'string',
            enum: ['error_message', 'constant'],
            description:
              'For rule_type="lookup" into a DataStore object: what happens when no record is found. "error_message": the record fails with a message. ' +
              '"constant": the target gets the value of lookup_error_constant. Refused for a lookup into an InfoObject, where BW offers no choice.',
          },
          lookup_error_constant: {
            type: 'string',
            description: 'The value the target gets when the lookup finds nothing; needs lookup_error_handling "constant".',
          },
          additional_source_fields: {
            type: 'array',
            items: { type: 'string' },
            description:
              'Additional source fields for rule_type="formula" and "routine". For a formula, combined with source_field, all listed fields are registered as inputs ' +
              'on the StepFormula rule — alongside the operands read out of the formula itself, so this is only needed for a field the expression does not name ' +
              'under its source-segment name. For a routine, the fields are wired into the routine next to the ones the rule already has. Example: ["QUANTITY_SOLD", "COST_PER_UNIT"].',
          },
          unit_source_field: {
            type: 'string',
            description:
              'Source unit/currency field for a COMBINED key-figure + unit/currency direct rule (rule_type="direct"). ' +
              'When set, target_infoobject is the key figure and this is the source field that fills its unit or currency. ' +
              'The target unit/currency field is derived automatically from the key figure\'s unit reference in the aDSO ' +
              '(the target key figure must reference a unit/currency field). The standalone unit/currency rule is folded ' +
              'into the combined rule and the transformation\'s currency/unit handling is switched on. ' +
              'Example: target_infoobject="QUANTITY", unit_source_field="QUANTITYUNIT".',
          },
          conversion: {
            type: 'object',
            description:
              'Currency or unit conversion for a rule on a key figure with a currency or unit; goes with rule_type="direct", "formula" and "routine" — the value is converted behind the assignment, formula or routine. ' +
              'Omitted or type "none": no conversion — the value is taken over as it is, which is also what direct, formula ' +
              'and constant rules on such a key figure get by default. Type "currency": convert with a currency translation ' +
              'type; type "unit": convert with a unit conversion type. The name is checked against the types defined on the ' +
              'system, and an unknown name is refused with the list of available ones. The source currency/unit comes from ' +
              'source_unit_field, else from the source key figure\'s own unit reference; a conversion type with a fixed ' +
              'source needs neither. The transformation\'s currency/unit handling is switched on.',
            properties: {
              type: { type: 'string', enum: ['none', 'currency', 'unit'] },
              name: { type: 'string', description: 'Currency translation type or unit conversion type (e.g. "CONV_TYPE").' },
              source_unit_field: {
                type: 'string',
                description: 'Source field holding the source currency or unit (e.g. "CURRENCY_FIELD").',
              },
            },
            required: ['type'],
          },
          aggregation: {
            type: 'string',
            enum: ['SUM', 'MOV', 'MIN', 'MAX', 'NOP'],
            description:
              'Aggregation type of the rule on a target key figure: "SUM" (summation), "MOV" (overwrite), "MIN", "MAX" ' +
              'or "NOP" (no aggregation). It decides what happens when several source records end up in one target ' +
              'record. Given alone (with transformation_name and target_infoobject only), it changes the aggregation ' +
              'and leaves the rule as it is; given with a rule change, both are saved together. Possible are MOV, NOP ' +
              'and the key figure\'s own aggregation (SUM for one without aggregation); MIN or MAX only for a key ' +
              'figure that aggregates that way, and MOV not into a data mart DataStore object. Anything else is ' +
              'refused with the possible values, as is a target field whose aggregation the target does not let a ' +
              'transformation override.',
          },
          transport: {
            type: 'string',
            description: 'Transport request number (e.g. DEVK900123). Only required if the BW system requires transport assignment.',
          },
        },
        required: ['transformation_name', 'target_infoobject'],
      },
    },
    {
      name: 'bw_delete_transformation_routine',
      description:
        'Remove a Start, End, or Expert routine from a Transformation. ' +
        "Removes the matching routine rule from the transformation's global routine group. " +
        'If no rules remain, removes the entire group. ' +
        'Returns lock_handle for bw_activate.',
      inputSchema: {
        type: 'object',
        properties: {
          transformation_name: {
            type: 'string',
            description: 'Transformation name (UUID-like key).',
          },
          routine_type: {
            type: 'string',
            enum: ['start', 'end', 'expert'],
            description: 'Routine to remove: "start", "end", or "expert".',
          },
        },
        required: ['transformation_name', 'routine_type'],
      },
    },
    {
      name: 'bw_set_transformation_routine',
      description:
        'Add a Start, End, or Expert routine to a Transformation. ' +
        'Creates the global routine group (group id="0") and ABAP/AMDP method stub. ' +
        'Returns lock_handle for bw_activate.',
      inputSchema: {
        type: 'object',
        properties: {
          transformation_name: {
            type: 'string',
            description: 'Transformation name (UUID-like key).',
          },
          routine_type: {
            type: 'string',
            enum: ['start', 'end', 'expert'],
            description: '"start" → GLOBAL_START, "end" → GLOBAL_END, "expert" → GLOBAL_EXPERT.',
          },
          transport: {
            type: 'string',
            description: 'Transport request number (e.g. DEVK900123). Only required if the BW system requires transport assignment.',
          },
        },
        required: ['transformation_name', 'routine_type'],
      },
    },
    {
      name: 'bw_set_transformation_expert_routine',
      description:
        'Write the CODE of an existing Start/End/Expert routine into the Transformation MASTER so it ' +
        'survives TLOGO regeneration — a full bw_activate(trfn) AND a transport import — then activate. ' +
        'Use this instead of abap-adt WriteSource on the generated /BIC/<uuid>_M class: WriteSource ' +
        'updates only the generated class body, which BW re-generates from the old master on the next ' +
        'trfn activation or transport import (symptom: "return type mismatch … OUTTAB[…]"). ' +
        'This tool replicates the Eclipse editor: it writes the class, then re-saves the transformation ' +
        'master and runs a TLOGO activation via the BW modeling endpoints. ' +
        'The routine must already exist (create it first with bw_set_transformation_routine). ' +
        'Activates automatically — no separate bw_activate needed.',
      inputSchema: {
        type: 'object',
        properties: {
          transformation_name: {
            type: 'string',
            description: 'Transformation name (UUID-like key).',
          },
          source: {
            type: 'string',
            description:
              'The complete routine method block: "METHOD <NAME> BY DATABASE PROCEDURE … ENDMETHOD." ' +
              'for AMDP (HANA) routines, or "METHOD <NAME> … ENDMETHOD." for ABAP routines — the same ' +
              'block shape abap-adt WriteSource(method=…) expects. AMDP SQLSCRIPT must be 7-bit ASCII ' +
              '(no umlauts / no <=). If omitted, the generated class is left untouched and only the ' +
              'master re-save + activation runs (to commit code already edited on the class).',
          },
          routine_type: {
            type: 'string',
            enum: ['start', 'end', 'expert'],
            description:
              '"expert" → GLOBAL_EXPERT (default), "start" → GLOBAL_START, "end" → GLOBAL_END. ' +
              'Selects the generated method name.',
          },
          transport: {
            type: 'string',
            description: 'Transport request number (e.g. DEVK900123). Required if the BW system requires transport assignment.',
          },
          class_name: {
            type: 'string',
            description:
              'Optional override for the generated class name (e.g. "/BIC/<uuid>_M"). ' +
              'Defaults to the class derived from the transformation. Use for non-standard/field routines.',
          },
          method_name: {
            type: 'string',
            description:
              'Optional override for the routine method name (e.g. a field-routine method). ' +
              'Defaults to GLOBAL_<ROUTINE_TYPE>. When set, the routine-exists guard is skipped.',
          },
        },
        required: ['transformation_name'],
      },
    },
    {
      name: 'bw_set_transformation_routine_fields',
      description:
        'Edit the field list of a global routine: the target fields the END routine writes (default), or with routine_type "start" the source fields the START routine reads. ' +
        'Requires the routine to exist — use bw_set_transformation_routine to create it first. ' +
        'Provide exactly one of: fields (explicit complete set of target fields the END routine should write) ' +
        'or exclude_fields (all target fields minus these). ' +
        'Rejected if neither or both are given, if any field name does not exist in the target segment, ' +
        'or if the resolved field set is empty. ' +
        'Does not activate. Returns lock_handle for bw_activate.',
      inputSchema: {
        type: 'object',
        properties: {
          transformation_name: {
            type: 'string',
            description: 'Transformation name (UUID-like key).',
          },
          fields: {
            type: 'array',
            items: { type: 'string' },
            description:
              'Explicit complete set of target field names the END routine should write ' +
              '(e.g. ["FIELD_A", "FIELD_B"]). Case-insensitive. ' +
              'Mutually exclusive with exclude_fields.',
          },
          routine_type: {
            type: 'string',
            enum: ['end', 'start'],
            description: '"end" (default): fields and exclude_fields name target fields the END routine writes. "start": they name source fields the START routine reads.',
          },
          exclude_fields: {
            type: 'array',
            items: { type: 'string' },
            description:
              'Target fields to exclude from the END routine — all other target fields are written. ' +
              'Case-insensitive. Mutually exclusive with fields.',
          },
          transport: {
            type: 'string',
            description: 'Transport request number (e.g. DEVK900123). Only required if the BW system requires transport assignment.',
          },
        },
        required: ['transformation_name'],
      },
    },
    {
      name: 'bw_update_transformation_settings',
      description:
        'Change the settings of a Transformation that are not rules: its switches, the options of single target fields, and the fields the extraction is grouped by. ' +
        'Switches: initialize_null_values (null values of the source arrive as initial values), enable_inverse_routines, error_handling_in_routines, and allow_currency_unit_conversion (the currency and unit handling, which also reshapes the rules of key figures with a unit or currency field). ' +
        'target_options sets, per target field, whether its conversion exit is performed (only for a field with a conversion routine, and not while its rule leaves it without update) ' +
        'and whether the value is checked against master data (only for a field BW names a master data object for). ' +
        'semantic_group_fields is the complete list of source fields the extraction is grouped by — records with the same values in them stay in one package; an empty list removes the grouping. ' +
        'Only what is passed changes; nothing is saved when every value is already in place. Returns lock_handle for bw_activate. ' +
        'Rules, routines and the runtime have their own tools (bw_update_transformation, bw_set_transformation_routine, bw_set_transformation_runtime).',
      inputSchema: {
        type: 'object',
        properties: {
          transformation_name: {
            type: 'string',
            description: 'Transformation name (UUID-like key).',
          },
          initialize_null_values: {
            type: 'boolean',
            description: 'Turn null values of the source into initial values.',
          },
          enable_inverse_routines: {
            type: 'boolean',
            description: 'Allow inverse routines for the routines of this transformation.',
          },
          error_handling_in_routines: {
            type: 'boolean',
            description: 'Allow routines to report erroneous records to the error handling of the DTP.',
          },
          allow_currency_unit_conversion: {
            type: 'boolean',
            description:
              'Currency and unit handling of the transformation. On: a key figure and its unit or currency field are filled by one rule, and the value can be converted. ' +
              'Off: each has a rule of its own and nothing is converted. The rules are brought into the form of the new state in the same save — a unit keeps the source field it was filled from — and the answer lists what changed; conversions are dropped when it is switched off.',
          },
          target_options: {
            type: 'array',
            description: 'Options of single target fields; only the properties given for a field change.',
            items: {
              type: 'object',
              properties: {
                target: { type: 'string', description: 'Target field name (e.g. "FIELD_NAME").' },
                perform_conversion_exit: {
                  type: 'boolean',
                  description: 'Perform the conversion exit of the field when it is filled.',
                },
                master_data_check: {
                  type: 'boolean',
                  description: 'Check the value against the master data of the object BW names for the field.',
                },
                rule_description: {
                  type: 'string',
                  description: 'Description of the rule that fills the field (standard rule group); an empty text removes it.',
                },
              },
              required: ['target'],
            },
          },
          semantic_group_fields: {
            type: 'array',
            items: { type: 'string' },
            description: 'Complete list of source fields the extraction is grouped by (e.g. ["FIELD_A", "FIELD_B"]); [] removes the grouping.',
          },
          transport: {
            type: 'string',
            description: 'Transport request number. Required on systems with transport obligation.',
          },
        },
        required: ['transformation_name'],
      },
    },
    {
      name: 'bw_update_transformation_rule_group',
      description:
        'Add, rename or remove a rule group of a Transformation, or list its groups. A rule group is a further set of rules on the same source and target: every group writes its own records into the target, which is how one source record becomes several target records. ' +
        'action "add" creates a group named by description: its key fields follow the rules of the standard group, every other field starts without a mapping. Set the rules of the group with bw_update_transformation and rule_group. ' +
        'action "use_standard_rule" makes the rule of target in the group follow the standard group again. action "rename" gives the group a new description; action "remove" deletes it with its rules. ' +
        'The standard group, the technical group and the group of the global routines belong to the transformation and are not removed. action "list" changes nothing. Returns lock_handle for bw_activate.',
      inputSchema: {
        type: 'object',
        properties: {
          transformation_name: {
            type: 'string',
            description: 'Transformation name (UUID-like key).',
          },
          action: {
            type: 'string',
            enum: ['list', 'add', 'rename', 'remove', 'use_standard_rule'],
            description: 'What to do with the rule group.',
          },
          group: {
            type: 'string',
            description: 'The rule group to rename, remove or change a rule in: its description or its id.',
          },
          description: {
            type: 'string',
            description: 'The name of the new rule group (add), or the new name of the group (rename).',
          },
          target: {
            type: 'string',
            description: 'For use_standard_rule: the target field whose rule follows the standard group again (e.g. "FIELD_NAME").',
          },
          transport: {
            type: 'string',
            description: 'Transport request number. Required on systems with transport obligation.',
          },
        },
        required: ['transformation_name', 'action'],
      },
    },
    {
      name: 'bw_set_transformation_runtime',
      description:
        'Switch a Transformation between HANA and ABAP runtime. ' +
        'Only changes the HANARuntime attribute — no rule changes. ' +
        'The current runtime is read from the active version; if it already matches, returns early. ' +
        'Activates automatically and verifies the change landed in the active version — no separate bw_activate needed. ' +
        'Returns an error (not success) if the switch does not persist, e.g. when the server refuses HANA runtime for this transformation.',
      inputSchema: {
        type: 'object',
        properties: {
          transformation_name: {
            type: 'string',
            description: 'Transformation name (UUID-like key).',
          },
          runtime: {
            type: 'string',
            enum: ['hana', 'abap'],
            description: '"hana" sets HANARuntime="true", "abap" sets HANARuntime="false".',
          },
          transport: {
            type: 'string',
            description: 'Transport request number (e.g. DEVK900123). Only required if the BW system requires transport assignment.',
          },
        },
        required: ['transformation_name', 'runtime'],
      },
    },
    {
      name: 'bw_check',
      description:
        'Run the activation checks of one BW object without activating it — the "Check" of the modeling tools. ' +
        'The saved, inactive version is validated exactly as an activation would validate it; nothing is generated and the active version stays as it is. ' +
        'Needs no lock handle and releases none, so it fits between two changes of the same object. ' +
        'Returns consistent true or false with the errors, warnings and information messages of the check. ' +
        'Use it before bw_activate to see whether the activation would go through, and after a failed activation to check a correction.',
      inputSchema: {
        type: 'object',
        properties: {
          object_type: {
            type: 'string',
            enum: ['adso', 'trfn', 'dtpa', 'iobj', 'trcs', 'rsds', 'hcpr', 'alvl', 'dest'],
            description:
              'Object type: adso, trfn, dtpa, iobj, trcs, rsds (DataSource), hcpr (CompositeProvider), ' +
              'alvl (Aggregation Level) or dest (Open Hub Destination).',
          },
          object_name: {
            type: 'string',
            description: 'Object name (e.g. "OBJECT_NAME" or "DTP_..."). For rsds, the DataSource name.',
          },
          source_system: {
            type: 'string',
            description: 'Source system name. Required when object_type is "rsds" (e.g. "LSYS_NAME").',
          },
        },
        required: ['object_type', 'object_name'],
      },
    },
    {
      name: 'bw_activate',
      description:
        'Activate one BW object (aDSO, Transformation, DTP, InfoObject, InfoSource, DataSource, CompositeProvider, or Aggregation Level). ' +
        'Pass the lock_handle from bw_update_adso or bw_update_transformation. ' +
        'For DTP and DataSource (rsds) activation use lock_handle="" (no lock needed — standalone activation). ' +
        'For object_type "rsds" also pass source_system (a DataSource is identified by DataSource name plus source system). ' +
        'Unlock is sent automatically after activation (not for DTPs or DataSources). ' +
        'The response lists any DTPs deactivated by impact analysis — these must be re-activated.',
      inputSchema: {
        type: 'object',
        properties: {
          object_type: {
            type: 'string',
            enum: ['adso', 'trfn', 'dtpa', 'iobj', 'trcs', 'rsds', 'hcpr', 'alvl', 'dest'],
            description:
              'Object type: adso, trfn, dtpa, iobj, trcs, rsds (DataSource), hcpr (CompositeProvider), ' +
              'alvl (Aggregation Level) or dest (Open Hub Destination).',
          },
          object_name: {
            type: 'string',
            description: 'Object name (e.g. "OBJECT_NAME" or "DTP_..."). For rsds, the DataSource name.',
          },
          lock_handle: {
            type: 'string',
            description:
              'Lock handle from bw_update_adso or bw_update_transformation. ' +
              'Use empty string "" for DTP and DataSource (rsds) activation, and for an ' +
              'Aggregation Level (alvl) created with bw_create_aggregation_level.',
          },
          source_system: {
            type: 'string',
            description: 'Source system name. Required when object_type is "rsds" (e.g. "LSYS_NAME").',
          },
          transport: {
            type: 'string',
            description: 'Transport request number. Required on systems with transport obligation.',
          },
        },
        required: ['object_type', 'object_name', 'lock_handle'],
      },
    },
    {
      name: 'bw_delete',
      description:
        'Delete a BW object permanently (aDSO, InfoObject, Transformation, DTP, Query, etc.). ' +
        'Sequence: lock (with /m) → DELETE → unlock. No activation needed — deletion is immediate. ' +
        'Queries (object_type "query", alias "elem") use a dedicated delete sequence; deleting a query ' +
        'does NOT delete the reusable components (variables, CKFs, RKFs) it references — only the query itself. ' +
        'BW keeps the object directory entry of a deleted query (TADIR, R3TR ELEM), as it does for a delete in the ' +
        'modeling tools; where it matters, it is removed in transaction SE03. ' +
        'A variable is deleted with object_type "variable"; a variable named under "query" or "elem" is recognised and deleted the same way. ' +
        'Planning sequences ("plsq"), planning filters ("filter") and conversion types ("ctrt", "uomt") are ' +
        'deleted on their active path; a filter still used by a sequence is refused with the sequence named. ' +
        'A DataSource (object_type "rsds") is deleted together with its source_system. ' +
        'Dependency note: delete aDSOs before their InfoObjects, not the other way around.',
      inputSchema: {
        type: 'object',
        properties: {
          object_type: {
            type: 'string',
            description: 'BW object type: adso, iobj, trfn, dtpa, rsds, query (alias elem), variable, etc.',
          },
          object_name: {
            type: 'string',
            description: 'Technical object name (e.g. "OBJECT_NAME").',
          },
          source_system: {
            type: 'string',
            description: 'Source system of the DataSource (e.g. "LSYS_NAME"). Required for object_type "rsds" only.',
          },
        },
        required: ['object_type', 'object_name'],
      },
    },
    {
      name: 'bw_unlock',
      description:
        'Release a lock on a BW object without activating it. ' +
        'Use this to discard changes and free the lock, e.g. after an aborted create or update. ' +
        'For DTPs (dtpa) this releases the DTP framework enqueue lock (SM12: RSBKDTP) that can ' +
        'otherwise linger and block the next run or edit of the same DTP.',
      inputSchema: {
        type: 'object',
        properties: {
          object_type: {
            type: 'string',
            enum: ['adso', 'trfn', 'trcs', 'iobj', 'area', 'dtpa', 'hcpr', 'alvl'],
            description:
              'Object type: adso, trfn, trcs, iobj, area (InfoArea), dtpa (DTP), ' +
              'hcpr (CompositeProvider) or alvl (Aggregation Level).',
          },
          object_name: {
            type: 'string',
            description: 'Object name (e.g. "OBJECT_NAME").',
          },
        },
        required: ['object_type', 'object_name'],
      },
    },
    {
      name: 'bw_get_infosource',
      description: 'Read an InfoSource (TRCS) structure — label, InfoArea, version status, the aggregation and DataStore-like switches, the owning object of a generated InfoSource, and the fields in their order with data type, length, precision and scale, key flag, InfoObject, conversion routine and unit or currency field.',
      inputSchema: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: 'InfoSource name (e.g. "INFOSOURCE_NAME").',
          },
        },
        required: ['name'],
      },
    },
    {
      name: 'bw_get_infoarea',
      description: 'Read an InfoArea definition — name, label, parent area, object status.',
      inputSchema: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: 'InfoArea name (e.g. "AREA_NAME").',
          },
        },
        required: ['name'],
      },
    },
    {
      name: 'bw_create_infosource',
      description:
        'Create a new InfoSource (TRCS) shell. ' +
        'Optionally copy fields from an existing aDSO, CompositeProvider, DataSource, InfoObject or InfoSource via copy_from_* parameters. ' +
        'Created inactive — call bw_activate with object_type "trcs" afterwards. ' +
        'To add fields after creation use bw_update_infosource.',
      inputSchema: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: 'InfoSource name (e.g. "INFOSOURCE_NAME").',
          },
          description: {
            type: 'string',
            description: 'Description / label for the InfoSource.',
          },
          info_area: {
            type: 'string',
            description: 'InfoArea to create the InfoSource in (e.g. "AREA_NAME").',
          },
          package: {
            type: 'string',
            description: 'Development package (default "$TMP").',
          },
          copy_from_object_name: {
            type: 'string',
            description: 'Technical name of the source object to copy fields from. Required when copy_from_object_type is set.',
          },
          copy_from_object_type: {
            type: 'string',
            enum: ['ADSO', 'HCPR', 'RSDS', 'IOBJ', 'TRCS'],
            description: 'Type of the source object: ADSO (aDSO), HCPR (CompositeProvider), RSDS (DataSource), IOBJ (InfoObject), TRCS (another InfoSource).',
          },
          copy_from_object_sub_type: {
            type: 'string',
            enum: ['ATTR', 'TEXT', 'HIER'],
            description: 'SubType for IOBJ only: ATTR (Attribute), TEXT (Text), HIER (Hierarchy).',
          },
          copy_from_source_system: {
            type: 'string',
            description: 'Source system name (required when copy_from_object_type is RSDS, e.g. "PC_FILE").',
          },
        },
        required: ['name', 'description', 'info_area'],
      },
    },
    {
      name: 'bw_update_infosource',
      description:
        'Change an InfoSource: description, the aggregation and DataStore-like switches, fields, key and field order. Everything not named stays as it is. ' +
        'fields adds fields: an InfoObject field needs infoobject_name only (type, length, text and conversion routine come from the InfoObject; its compounding parents and the unit InfoObject of a key figure are added with it; a non-cumulative key figure is refused), a plain field needs name and type. ' +
        'change_fields changes existing fields: a plain field can be renamed and given another text, type, length, precision, scale, conversion routine or unit field; infoobject_name binds a field to an InfoObject, and an empty infoobject_name turns an InfoObject field into a plain field of the same type. ' +
        'remove_fields deletes fields; a field that is the unit field of another one or the compounding parent of a remaining characteristic is refused. ' +
        'key_fields sets the complete key in key order and moves the key fields to the front; key figures and fields of type CURR, QUAN, FLTP, STRG, SSTR, RSTR or RAW cannot be key fields. ' +
        'field_order names the fields that come first; the others follow in their present order. ' +
        'An InfoSource stores neither an aggregation nor a fixed unit for a plain field. The server does not return the conversion routine of a plain field and drops it with the next change of the InfoSource, so pass conversion_routine again for every plain field that has one. ' +
        'Returns a lock_handle for bw_activate.',
      inputSchema: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: 'InfoSource name (e.g. "INFOSOURCE_NAME").',
          },
          description: {
            type: 'string',
            description: 'New description text (optional — omit to leave unchanged).',
          },
          aggregation: {
            type: 'boolean',
            description: 'Switch "Aggregation" of the InfoSource: records with the same key are aggregated.',
          },
          datastore_like: {
            type: 'boolean',
            description: 'Switch that makes the InfoSource behave like a DataStore object. Turning it on adds the record mode field if it is missing; that field cannot be removed while the switch is on.',
          },
          fields: {
            type: 'array',
            description: 'Fields to add at the end of the field list. A field that exists already is refused; use change_fields for it.',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', description: 'Field name of a plain field (e.g. "FIELD_NAME"): starts with a letter, no two underscores in a row. Not needed for an InfoObject field.' },
                infoobject_name: { type: 'string', description: 'InfoObject to add as a field (e.g. "INFOOBJECT_NAME"); the field is named after it.' },
                type: { type: 'string', description: 'Plain field: ABAP data type (e.g. CHAR, NUMC, DEC, CURR, QUAN, CUKY, UNIT, DATS, INT4).' },
                length: { type: 'number', description: 'Plain field: length, for CHAR, NUMC and the like.' },
                precision: { type: 'number', description: 'Plain field of type DEC, CURR or QUAN: total number of digits.' },
                scale: { type: 'number', description: 'Plain field of type DEC, CURR or QUAN: decimal places.' },
                label: { type: 'string', description: 'Plain field: description.' },
                conversion_routine: { type: 'string', description: 'Plain field: conversion routine (e.g. "ALPHA").' },
                unit_field: { type: 'string', description: 'Plain field of type CURR or QUAN: the field of type CUKY or UNIT that holds its currency or unit.' },
                is_key: { type: 'boolean', description: 'Add the field to the end of the key. For an InfoObject its compounding parents become key fields too.' },
              },
            },
          },
          change_fields: {
            type: 'array',
            description: 'Changes to existing fields, one entry per field.',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', description: 'Present name of the field (e.g. "FIELD_NAME").' },
                new_name: { type: 'string', description: 'New name of a plain field. Key and unit references follow.' },
                label: { type: 'string', description: 'New description of a plain field.' },
                type: { type: 'string', description: 'New ABAP data type of a plain field. Length, precision and scale of the old type are dropped unless given again.' },
                length: { type: 'number', description: 'New length.' },
                precision: { type: 'number', description: 'New total number of digits (DEC, CURR, QUAN).' },
                scale: { type: 'number', description: 'New number of decimal places (DEC, CURR, QUAN).' },
                conversion_routine: { type: 'string', description: 'Conversion routine; an empty string removes it.' },
                unit_field: { type: 'string', description: 'Unit or currency field of a CURR or QUAN field; an empty string removes the reference.' },
                infoobject_name: { type: 'string', description: 'An InfoObject name binds the field to that InfoObject (pass it alone); an empty string turns an InfoObject field into a plain field.' },
              },
              required: ['name'],
            },
          },
          remove_fields: {
            type: 'array',
            items: { type: 'string' },
            description: 'Field names to remove from the InfoSource (e.g. FIELD_NAME). Other existing fields are preserved.',
          },
          key_fields: {
            type: 'array',
            items: { type: 'string' },
            description: 'The complete key in key order; an empty list removes the key.',
          },
          field_order: {
            type: 'array',
            items: { type: 'string' },
            description: 'Field names in the order they are to come first; fields not named follow in their present order.',
          },
          transport: {
            type: 'string',
            description: 'Transport request number (e.g. DEVK900123). Only required if the BW system requires transport assignment.',
          },
        },
        required: ['name'],
      },
    },
    {
      name: 'bw_get_dtps',
      description:
        'List DTPs (Data Transfer Processes) that depend on a BW object. ' +
        'Uses the xref endpoint filtered to DTPA object type. ' +
        'Use object_type=TRFN and the transformation name to find DTPs after activating a transformation.',
      inputSchema: {
        type: 'object',
        properties: {
          object_type: {
            type: 'string',
            description: 'Object type of the referenced object: ADSO, TRFN, IOBJ, etc.',
          },
          object_name: {
            type: 'string',
            description: 'Object name to find dependent DTPs for.',
          },
        },
        required: ['object_type', 'object_name'],
      },
    },
    {
      name: 'bw_get_dtp',
      description:
        'Read a DTP (Data Transfer Process) definition — source, target, transformation, extraction settings, and filter fields (selections and routines). ' +
        'Use bw_xref on an aDSO to find the DTP name first. ' +
        'To find only the process chain a DTP belongs to, use bw_xref with object_type=DTPA instead — it is faster and avoids loading the full DTP definition.',
      inputSchema: {
        type: 'object',
        properties: {
          dtp_name: {
            type: 'string',
            description: 'DTP name (e.g. "DTP_...").',
          },
          format: {
            type: 'string',
            enum: ['text', 'raw'],
            description: '"text" (default): readable summary. "raw": the unmodified XML.',
          },
        },
        required: ['dtp_name'],
      },
    },
    {
      name: 'bw_get_process_chain',
      description:
        'Read a Process Chain (RSPC) definition — header metadata, scheduling and monitoring ' +
        'settings, all steps (nodes) with type, variant, and last execution status, ' +
        'step dependencies (edges) with branch conditions for DECISION nodes, ' +
        'and inline variant details. ' +
        'By default (include_variant_details=true), automatically fetches and embeds the full ' +
        'variant configuration for each step that has detail available, and for a program step with a report variant ' +
        'the values stored in that variant (as bw_get_program_variant reads them). ' +
        'Steps without variant detail (DTP_LOAD, OR, AND, EXOR, CHAIN) are shown without extra detail — ' +
        'for DTP_LOAD use bw_get_dtp, for CHAIN use bw_get_process_chain recursively. ' +
        'Set include_variant_details=false for a faster structural overview without variant detail. ' +
        'Use bw_search with object_type=RSPC to find chain names first.',
      inputSchema: {
        type: 'object',
        properties: {
          chain_name: {
            type: 'string',
            description: 'Process chain technical name (e.g. "CHAIN_NAME"). Case-insensitive.',
          },
          format: {
            type: 'string',
            enum: ['text', 'raw'],
            description: 'Output format. "text" (default): compact human-readable summary. "raw": full parsed JSON.',
          },
          include_variant_details: {
            type: 'boolean',
            description: 'If true (default), fetches variant configuration detail for each step automatically and includes it inline. Set to false to skip variant detail fetching for faster response on large chains.',
          },
        },
        required: ['chain_name'],
      },
    },
    {
      name: 'bw_get_process_variant',
      description:
        'Read the detail configuration of a single Process Variant from a Process Chain step. ' +
        'Covers all process types: ABAP (report name + selection variant), ADSOACT (aDSO activation), ' +
        'ADSOREM (request cleanup), PLSWITCHL/PLSWITCHP (planning mode switch), DTP_LOAD, ' +
        'DECISION, and any other type — oDetail is returned as indented JSON for unknown types. ' +
        'Get process_type and variant_name from bw_get_process_chain output (sProcessType and sProcessVariant fields). ' +
        'Use format="raw" to see the full unformatted JSON.',
      inputSchema: {
        type: 'object',
        properties: {
          process_type: {
            type: 'string',
            description: 'Process type technical name from the chain step (e.g. "ABAP", "DTP_LOAD", "ADSOACT", "ADSOREM", "PLSWITCHL", "PLSWITCHP", "DECISION"). Case-insensitive.',
          },
          variant_name: {
            type: 'string',
            description: 'Process variant technical name from the chain step (e.g. "ILV_...", "DTP_...", "DEL_..."). Case-insensitive.',
          },
          format: {
            type: 'string',
            enum: ['text', 'raw'],
            description: 'Output format. "text" (default): readable summary with oDetail as indented JSON. "raw": full parsed JSON.',
          },
        },
        required: ['process_type', 'variant_name'],
      },
    },
    {
      name: 'bw_get_program_variant',
      description:
        'Read the values stored in an ABAP report variant (SE38 selection variant) — what a program step of a process chain actually runs with, ' +
        'for example which object a deletion program empties and with which selection. ' +
        'Returns every parameter with its value and every select-option with SIGN, OPTION, LOW and HIGH; ' +
        'fields that take their value from a selection variable at runtime (a TVARVC variable with its current value, or a dynamic date calculation with its offsets) are marked, ' +
        'as are protected and hidden fields. Empty fields are listed by name only. ' +
        'Omit report_variant to list the variants of the program. System variants (CUS&..., SAP&...) are read from client 000. ' +
        'Read-only, through the ADT DataPreview service; works on BW/4HANA and on classic BW. ' +
        'A variant stored in a format this reader does not know is reported as unreadable instead of being shown with wrong values.',
      inputSchema: {
        type: 'object',
        properties: {
          program: {
            type: 'string',
            description: 'ABAP program / report name (e.g. "REPORT_NAME"). Case-insensitive.',
          },
          report_variant: {
            type: 'string',
            description: 'Variant name (e.g. "VARIANT_NAME"). Omit to list the variants of the program.',
          },
          format: {
            type: 'string',
            enum: ['text', 'raw'],
            description: '"text" (default): readable summary, at most 50 rows per select-option. "raw": the decoded variant as JSON, every row.',
          },
        },
        required: ['program'],
      },
    },
    {
      name: 'bw_list_requests',
      description:
        'List the recent load requests of an InfoProvider from the runtime request monitor, ' +
        'with decoded request status, record counts and timestamps. ' +
        'Returns one entry per request including the internal request TSN, which is the ' +
        'input for bw_get_request. Read-only. ' +
        'Use bw_search to find the target technical name first. ' +
        'Performance: listing cost scales with the number of returned rows because each row ' +
        'is enriched on the backend (a per-row cross-reference read). top bounds the result set; ' +
        'created_from and status only help by returning fewer rows, not by making a row cheaper. ' +
        'For providers with long load histories, use a narrow created_from window or a small top.',
      inputSchema: {
        type: 'object',
        properties: {
          target: {
            type: 'string',
            description: 'Target InfoProvider technical name (e.g. "OBJECT_NAME"). Case-insensitive.',
          },
          target_type: {
            type: 'string',
            description: 'Target object type (default "ADSO").',
          },
          storage: {
            type: 'string',
            description:
              'Comma-separated storage area codes (default "AQ,AX,AT"; for target_type "IOBJ" ' +
              '"ATAT,ATTE,ATHI" — attributes, texts, hierarchies).',
          },
          status: {
            type: 'string',
            description: 'Comma-separated request status codes to include (default "N,GG,GR,YG,RR,YR,RG,U,Y,X").',
          },
          created_from: {
            type: 'string',
            description:
              'Optional server-side lower time bound, ISO 8601 with milliseconds and Z ' +
              '(24 chars, e.g. "YYYY-MM-DDTHH:MM:SS.000Z"). Returns only requests created at or ' +
              'after this time (open upper bound = now). Narrows the result set, which reduces ' +
              'per-row backend enrichment cost. Recommended for providers with long load histories.',
          },
          top: {
            type: 'number',
            description:
              'Upper cap on the number of requests to return (default 3). Each returned row triggers ' +
              'an expensive per-row backend read, so keep this small; raise it only when needed.',
          },
        },
        required: ['target'],
      },
    },
    {
      name: 'bw_get_request',
      description:
        'Full status analysis of one load request in a single call, bundling the request ' +
        'header, DTP information (including start, finish and duration), the process step ' +
        'chain and the message log, errors with their long text. Read-only. ' +
        'For a DTP request that did not finish green, the messages of its data packages are added ' +
        'from the step log of the process chain run that executed it — with message variables and ' +
        'the program location of a runtime error. A request run outside a process chain has no ' +
        'such log, and the output says so. ' +
        'The request TSN comes from bw_list_requests output.',
      inputSchema: {
        type: 'object',
        properties: {
          request_tsn: {
            type: 'string',
            description: 'Internal request TSN from bw_list_requests output.',
          },
          storage: {
            type: 'string',
            description:
              'Storage area code (default "AQ"). Take it from the "Storage" line of the ' +
              'bw_list_requests output — the code differs by target type (e.g. AQ inbound, ' +
              'AT/AX active data aDSO, ATTE active text table InfoObject). A wrong code 404s ' +
              'the header/DTP/process sections, but the message log is still returned.',
          },
          format: {
            type: 'string',
            enum: ['text', 'raw'],
            description: 'Output format. "text" (default): readable summary. "raw": full parsed JSON of all four payloads, plus the process chain step log where one is read.',
          },
        },
        required: ['request_tsn'],
      },
    },
    {
      name: 'bw_activate_request',
      description:
        'Activate loaded data (DSO request activation): move a finished load from the Inbound ' +
        'Table into the active data table and change log. This is the runtime request activation, ' +
        'NOT the modeling-object activation done by bw_activate. ' +
        'Only applies to aDSOs that have an activation step (not inbound-only staging aDSOs). ' +
        'Activates all previous loads up to the given request. ' +
        'Asynchronous: a successful call starts activation; monitor completion via ' +
        'bw_list_requests / bw_get_request.',
      inputSchema: {
        type: 'object',
        properties: {
          request_tsn: {
            type: 'string',
            description: 'Load request TSN to activate (from bw_list_requests / bw_run_dtp output).',
          },
          storage: {
            type: 'string',
            description: 'Storage area code the request lives in (default "AQ").',
          },
        },
        required: ['request_tsn'],
      },
    },
    {
      name: 'bw_delete_request',
      description:
        'Delete load requests from an InfoProvider, removing the data they brought in along ' +
        'with their entry in the request management. This is the precondition BW demands ' +
        'before several follow-up steps — above all switching a DTP from delta to full ' +
        'extraction, which BW refuses while delta requests remain in the target. ' +
        'NOT the same as selective deletion of records by condition, which removes rows but ' +
        'leaves the request. ' +
        'Handles both kinds of request: a load request in the inbound queue is deleted, an ' +
        'activation request is rolled back instead — a rollback also undoes every later ' +
        'activation and removes the load request underneath it. ' +
        'Use all_requests=true with target to clear a provider completely, which is the ' +
        'regular case before an extraction-mode change. One call handles the latest 200 ' +
        'requests at most and says so when more may be left; to empty an aDSO use ' +
        'bw_delete_adso_data_all, which has no such limit. ' +
        'Asynchronous: a successful call starts the deletion; confirm with bw_list_requests. ' +
        'Returns which requests were rolled back and which were deleted.',
      inputSchema: {
        type: 'object',
        properties: {
          request_tsn: {
            type: 'string',
            description:
              'Request TSN to delete (from bw_list_requests / bw_run_dtp output). ' +
              'Omit when using all_requests.',
          },
          storage: {
            type: 'string',
            description:
              'Storage area code the request lives in (default "AQ"). Take it from the ' +
              '"Storage" line of bw_list_requests. AT/AX mark an activation request, which ' +
              'is rolled back rather than deleted; so does every InfoObject storage ' +
              '(ATAT, ATTE, ATHI), since InfoObject loads write straight into active data.',
          },
          target: {
            type: 'string',
            description:
              'Target InfoProvider technical name (e.g. "OBJECT_NAME"). Required with ' +
              'all_requests; optional with request_tsn, where it lets the tool report which ' +
              'further requests a rollback cascade took with it.',
          },
          target_type: {
            type: 'string',
            description: 'Target object type (default "ADSO").',
          },
          all_requests: {
            type: 'boolean',
            description:
              'Delete every request of target in one run (default false): roll back the ' +
              'activations, then delete what is left in the inbound queue. At most 200 ' +
              'requests per call.',
          },
        },
        required: [],
      },
    },
    {
      name: 'bw_set_adso_planning_mode',
      description:
        'Switch a planning-enabled aDSO between interactive planning ("planning") and loading ' +
        '("loading", shown as "Staging" in the BW cockpit). In planning mode, input-ready ' +
        'queries and planning functions write to the aDSO; in loading mode, DTPs load it. ' +
        'Reads the mode before and after the switch and returns both. ' +
        'Not a modeling change: no lock, no transport, no activation.',
      inputSchema: {
        type: 'object',
        properties: {
          adso_name: {
            type: 'string',
            description: 'Technical name of the aDSO (e.g. "OBJECT_NAME").',
          },
          mode: {
            type: 'string',
            enum: ['planning', 'loading'],
            description: '"planning" for interactive planning, "loading" for staging/loading.',
          },
        },
        required: ['adso_name', 'mode'],
      },
    },
    {
      name: 'bw_delete_adso_data_all',
      description:
        'Empty an aDSO completely: all rows of the inbound table, the active table and the ' +
        'change log, and all its requests, in one run and for any number of requests ("delete ' +
        'data from all tables" in the BW cockpit). ' +
        'Without confirm=true it deletes nothing and returns a preview: the requests per ' +
        'storage and the rows per table. Show the preview to the user before confirming; the ' +
        'deletion cannot be undone. ' +
        'Use it before a change that needs an empty aDSO, such as a key change. An aDSO in ' +
        'planning mode has to be switched to loading first (bw_set_adso_planning_mode). For records by ' +
        'condition use bw_delete_adso_data_selective, for single load requests ' +
        'bw_delete_request. ' +
        'Waits for the background job of BW, which takes a minute even for little data and ' +
        'longer with thousands of requests, then reads back and reports whether anything is ' +
        'left. If the call is cut off, the deletion goes on in BW and may not even have ' +
        'started: wait two minutes and call again without confirm before repeating it.',
      inputSchema: {
        type: 'object',
        properties: {
          adso_name: {
            type: 'string',
            description: 'Technical name of the aDSO (e.g. "OBJECT_NAME").',
          },
          confirm: {
            type: 'boolean',
            description: 'true deletes; otherwise only a preview is returned (default false).',
          },
          delete_archive: {
            type: 'boolean',
            description:
              'Also delete the data the aDSO has archived with a data archiving process ' +
              '(default false). Data in the cold tier of the aDSO is deleted either way.',
          },
        },
        required: ['adso_name'],
      },
    },
    {
      name: 'bw_delete_adso_data_selective',
      description:
        'Selectively delete records from an aDSO by conditions on its ' +
        'characteristics, or simulate the deletion to count the matching records. ' +
        'Simulates by default; pass simulate=false to actually delete. ' +
        'Conditions are select-option rows per field; several rows on one field are combined ' +
        'with OR, rows on different fields with AND. ' +
        'BW decides by aDSO type which tables the deletion covers (for a standard aDSO the ' +
        'active table only, for other types also the inbound table); the change log is not ' +
        'touched, and the requests stay in the request management. To remove whole load ' +
        'requests, use bw_delete_request instead; to empty the aDSO, bw_delete_adso_data_all. ' +
        'Returns the record count summed over all affected tables, with the BW messages that ' +
        'name each table and its count.',
      inputSchema: {
        type: 'object',
        properties: {
          adso_name: {
            type: 'string',
            description: 'Technical name of the aDSO (e.g. "OBJECT_NAME").',
          },
          conditions: {
            type: 'array',
            minItems: 1,
            description:
              'At least one condition. Only key fields can be restricted when the aDSO has a ' +
              'key; an invalid field is answered with the list of allowed ones.',
            items: {
              type: 'object',
              properties: {
                field: {
                  type: 'string',
                  description: 'Field or InfoObject name in the aDSO (e.g. "FIELD_NAME").',
                },
                sign: {
                  type: 'string',
                  enum: ['I', 'E'],
                  description: '"I" include (default) or "E" exclude.',
                },
                option: {
                  type: 'string',
                  enum: ['EQ', 'NE', 'LT', 'LE', 'GT', 'GE', 'BT', 'CP'],
                  description:
                    'Comparison operator (default "EQ"). BT needs high. CP takes a pattern with ' +
                    '"*" and is refused for fields with a conversion exit and date/time fields.',
                },
                low: {
                  type: 'string',
                  description:
                    'Value in external format, as shown in the BW UI (e.g. a calendar month ' +
                    'as "MM.YYYY"). An internal value is accepted by BW but matches nothing, so ' +
                    'simulate first. "#" stands for the initial (empty) value.',
                },
                high: {
                  type: 'string',
                  description: 'Upper bound, only for BT.',
                },
              },
              required: ['field', 'low'],
            },
          },
          simulate: {
            type: 'boolean',
            description: 'Only count the matching records, delete nothing (default true).',
          },
          propagate_deletion: {
            type: 'boolean',
            description:
              'The cockpit option "Propagate deletion" (default false). BW offers it only for ' +
              'aDSOs that write a change log.',
          },
          force_deletion: {
            type: 'boolean',
            description: 'Force the deletion where BW otherwise refuses it (default false).',
          },
          job_name: {
            type: 'string',
            description: 'Name of the background job (default: BW-generated).',
          },
        },
        required: ['adso_name', 'conditions'],
      },
    },
    {
      name: 'bw_list_remodeling_requests',
      description:
        'List remodeling requests from the remodeling monitor, with decoded status, last run ' +
        'and creator. Remodeling changes the structure of an existing InfoProvider (e.g. adding, ' +
        'deleting or reassigning a field of an aDSO) and converts the data it already holds. ' +
        'Read-only. ' +
        'Rules are not created by this tool family — BW creates one automatically when an ' +
        'aDSO holding data is activated after a change that cannot be applied to the existing ' +
        'data in place (changing the key definition, deleting a field, changing a data type). ' +
        'Merely appending a field does not trigger one: the column is added and old records ' +
        'keep the initial value. The activation reports "remodeling rule <ID> created instead ' +
        'of the activation"; that ID is the remodeling_rule of the resulting request.',
      inputSchema: {
        type: 'object',
        properties: {
          info_provider: {
            type: 'string',
            description:
              'Optional InfoProvider technical name (e.g. "OBJECT_NAME") to filter on. ' +
              'Case-insensitive. Omit to list requests of all InfoProviders.',
          },
          status: {
            type: 'string',
            description:
              'Optional comma-separated status codes to include: N not scheduled, S scheduled, ' +
              'R running, C completed, E error. Omit to list every request regardless of status.',
          },
          top: {
            type: 'number',
            description:
              'Upper cap on the number of requests to return (default 20). When the cap cuts ' +
              'the list short, the output says so and reports the total — do not read a ' +
              'truncated list as the complete set of open requests.',
          },
        },
      },
    },
    {
      name: 'bw_get_remodeling_request',
      description:
        'Full status of one remodeling request: header, the five processing steps ' +
        '(CHECK, SAVE, CONVERT, ACTIVATE, CLEANUP) with their individual status, and the ' +
        'application log messages. Read-only. ' +
        'This is the tool to diagnose a failed remodeling — the log carries the reason. ' +
        'A "running" status is never reported on the monitor service alone: it is buffered and ' +
        'keeps reporting Running after a run has finished, so the status is cross-checked ' +
        'against the runtime tables and the batch job. A corrected status names its source; ' +
        'if the run is demonstrably over but the header still lags, the output warns about it. ' +
        'Poll this tool to wait for a run to finish.',
      inputSchema: {
        type: 'object',
        properties: {
          info_provider: {
            type: 'string',
            description: 'InfoProvider technical name the rule belongs to. Case-insensitive.',
          },
          remodeling_rule: {
            type: 'string',
            description: 'Remodeling rule ID, from bw_list_remodeling_requests output.',
          },
          request_number: {
            type: 'string',
            description:
              'Optional request GUID from bw_list_remodeling_requests output. When omitted, the ' +
              'most recent request of the given InfoProvider and rule is resolved automatically.',
          },
          include_log: {
            type: 'boolean',
            description: 'Include the application log messages (default true).',
          },
          format: {
            type: 'string',
            enum: ['text', 'raw'],
            description: 'Output format. "text" (default): readable summary. "raw": full parsed JSON.',
          },
        },
        required: ['info_provider', 'remodeling_rule'],
      },
    },
    {
      name: 'bw_run_remodeling',
      description:
        'Start, restart or reset a remodeling request. WRITE OPERATION WITH DATA IMPACT: ' +
        'executing a remodeling rule restructures the InfoProvider and converts its existing ' +
        'data — it is not a plain reload and cannot simply be undone. ' +
        'Asynchronous: the call schedules the run; monitor completion with ' +
        'bw_get_remodeling_request. ' +
        'Actions: "execute" starts a request that has not run, "restart" resumes a failed one, ' +
        '"reset" resets the whole request, "reset_step" resets only the current step.',
      inputSchema: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['execute', 'restart', 'reset', 'reset_step'],
            description: 'Action to perform (default "execute").',
          },
          info_provider: {
            type: 'string',
            description: 'InfoProvider technical name the rule belongs to. Case-insensitive.',
          },
          remodeling_rule: {
            type: 'string',
            description: 'Remodeling rule ID, from bw_list_remodeling_requests output.',
          },
          request_number: {
            type: 'string',
            description:
              'Optional request GUID from bw_list_remodeling_requests output. When omitted, the ' +
              'most recent request of the given InfoProvider and rule is resolved automatically.',
          },
          start: {
            type: 'string',
            description:
              'Start time for "execute" and "restart": "immediate" (default) or an ISO 8601 ' +
              'timestamp to schedule the background job for a later point in time. ' +
              'Ignored by the reset actions.',
          },
        },
        required: ['info_provider', 'remodeling_rule'],
      },
    },
    {
      name: 'bw_create_dtp',
      description:
        'Create a new DTP (Data Transfer Process) for an existing Transformation and activate it. ' +
        'The DTP name is server-generated. ' +
        'Optionally set a filter on one source field (Equal operator). ' +
        'After creation the DTP is activated automatically. ' +
        'IMPORTANT: Before calling this tool, always check the full transformation chain. ' +
        'The DTP needs every transformation on the path from its source to its target: one for a direct ' +
        'connection (e.g. ADSO->ADSO), one per step when the path runs through InfoSources ' +
        '(e.g. ADSO->TRCS->TRCS->ADSO has three). Pass them all as trfn_names; ' +
        'source_name/source_type = the start object, target_name/target_type = the end object. ' +
        'The path is checked before anything is created: a missing transformation is reported with the ' +
        'object where the path breaks, and the order of the list does not matter. ' +
        'Use bw_get_transformation or bw_xref to determine the chain before creating the DTP. ' +
        'DataSource source: set source_type "RSDS" and pass source_system (the DataSource source system). ' +
        'source_name is then the plain DataSource name; the tool builds the RSDS compound source key internally.',
      inputSchema: {
        type: 'object',
        properties: {
          trfn_names: {
            type: 'array',
            items: { type: 'string' },
            description: 'Technical names (UUID-like keys) of every transformation on the path from source to target — one entry for a direct connection, one per step for a path through InfoSources. Any number of steps.',
          },
          trfn_name: {
            type: 'string',
            description: 'Single transformation of a direct connection. Same as trfn_names with one entry.',
          },
          trfn_name_2: {
            type: 'string',
            description: 'Second transformation of a two-step path, together with trfn_name. For longer paths use trfn_names.',
          },
          source_name: {
            type: 'string',
            description: 'Source object name (e.g. "SOURCE_NAME").',
          },
          source_type: {
            type: 'string',
            description: 'Source object type (e.g. "ADSO", "TRCS", "RSDS"). Use "RSDS" for a DataSource source — source_system is then required. Use "ELEM" for a query released as an InfoProvider; source_name is then the technical name of the query.',
          },
          source_system: {
            type: 'string',
            description: 'Source system name of the DataSource. Required when source_type is "RSDS".',
          },
          target_name: {
            type: 'string',
            description: 'Target object name (e.g. "TARGET_NAME").',
          },
          target_type: {
            type: 'string',
            description: 'Target object type (e.g. "ADSO"). Use "IOBJ" to load into an InfoObject; ' +
              'the loaded sub-object (attributes / texts / hierarchies) is selected with ' +
              'target_object_subtype.',
          },
          target_object_subtype: {
            type: 'string',
            enum: ['ATTR', 'TEXT', 'HIER'],
            description: 'InfoObject sub-object to load into. Only applies when target_type is "IOBJ". ' +
              'ATTR (default) = attributes/master data (IOBJA), TEXT = texts (IOBJT), ' +
              'HIER = hierarchies (IOBJH). Must match the sub-object the transformation chain targets.',
          },
          description: {
            type: 'string',
            description: 'Optional DTP description text (default: empty).',
          },
          package: {
            type: 'string',
            description: 'Development package (default "$TMP").',
          },
          ...DTP_FILTER_SCHEMA_PROPS,
        },
        required: ['source_name', 'source_type', 'target_name', 'target_type'],
      },
    },
    {
      name: 'bw_run_dtp',
      description:
        'Start (execute) a run of an existing, active DTP. ' +
        'Triggers the load with a single request and returns the new run request id. ' +
        'The returned request_id is the RSPM request TSN: pass it straight into ' +
        'bw_get_request (as request_tsn) to monitor load status — no bw_list_requests lookup needed.',
      inputSchema: {
        type: 'object',
        properties: {
          dtp_name: {
            type: 'string',
            description: 'Technical name of the DTP to run (e.g. "DTP_...").',
          },
        },
        required: ['dtp_name'],
      },
    },
    {
      name: 'bw_set_dtp_filter_routine',
      description:
        'Set an ABAP filter routine on a DTP filter field. Use this only when custom ABAP code is needed for the filter logic; for value sets, ranges and patterns use the filter parameters of bw_update_dtp. ' +
        'Repeatable on the same field: the routine replaces the previous one, existing value selections on the field are kept, and a failed attempt leaves neither a routine nor a generated report behind.',
      inputSchema: {
        type: 'object',
        properties: {
          dtp_name: {
            type: 'string',
            description: 'DTP name (e.g. "DTP_...").',
          },
          field_name: {
            type: 'string',
            description: 'Filter field name as it appears in the DTP XML fields element.',
          },
          routine_code: {
            type: 'string',
            description: 'ABAP routine code (plain text, without FORM/ENDFORM wrapper).',
          },
          global_code: {
            type: 'string',
            description: 'Optional global declarations for the routine.',
          },
        },
        required: ['dtp_name', 'field_name', 'routine_code'],
      },
    },
    {
      name: 'bw_update_dtp',
      description:
        'Update DTP properties: description, the value selection of one filter field, extraction mode (Full vs Delta), and/or the semantic group. Use this for setting filter values on existing filter fields. ' +
        'A filter is written per field as a complete selection — a second call on the same field replaces the first, it does not add to it, so pass the whole value set at once. ' +
        'Note: switching extraction mode between Delta and Full (and back) has BW delta-init implications — a later delta load may require re-initialization of the delta on the source.',
      inputSchema: {
        type: 'object',
        properties: {
          dtp_name: {
            type: 'string',
            description: 'DTP name to update (e.g. "DTP_...").',
          },
          description: {
            type: 'string',
            description: 'New description text for the DTP.',
          },
          ...DTP_FILTER_SCHEMA_PROPS,
          filter_clear_fields: {
            type: 'string',
            description:
              'Comma-separated list of field names whose value selections are removed. The field ' +
              'is deselected as well unless it carries a filter routine, which then stays the ' +
              'active filter.',
          },
          extraction_mode: {
            type: 'string',
            enum: ['full', 'delta'],
            description: 'Switch the DTP extraction mode. "full" sets extractionMode="F"; "delta" sets extractionMode="D" (only valid for delta-capable sources). Switching modes has delta-init implications — see the tool note.',
          },
          semantic_group_fields: {
            type: 'string',
            description:
              'Comma-separated list of field names that form the semantic group (e.g. "FIELD_NAME,/BIC/FIELD_NAME"). ' +
              'Replaces the current selection completely: the listed fields become the semantic group, all others are deselected. ' +
              'Pass an empty string to clear the semantic group. Use bw_get_dtp to read the available group field names — ' +
              'they must match exactly, including any /BIC/ prefix.',
          },
          transport: {
            type: 'string',
            description: 'Transport request number. Required on systems with transport obligation.',
          },
          package_size: {
            type: 'number',
            description: 'Extraction: package size in records (at least 1).',
          },
          parallel_extraction: {
            type: 'boolean',
            description: 'Extraction: extract data packages in parallel. Only when the server admits it for this DTP (see bw_get_dtp, PAR_X).',
          },
          technical_request_status: {
            type: 'string',
            enum: ['green', 'red'],
            description: 'Execution: technical status of a request with warnings.',
          },
          overall_request_status: {
            type: 'string',
            enum: ['automatic', 'manual'],
            description: 'Execution: how the overall request status is set. An Open Hub Destination that sets the status externally stays "manual".',
          },
          repeat_red_requests_in_process_chain: {
            type: 'boolean',
            description: 'Execution: automatically repeat red requests when the DTP runs in a process chain.',
          },
          extract_all_green_requests: {
            type: 'boolean',
            description: 'Request selection: extract all green requests (ignore the overall status). Only when the server admits it (IGNORE_QUALOK).',
          },
          retrieve_until_no_more_new_data: {
            type: 'boolean',
            description: 'Request selection: retrieve until no more new data (FETCHUNTILEOF).',
          },
          get_all_new_data_request_by_request: {
            type: 'boolean',
            description: 'Request selection, delta only: get all new data request by request (SINGLEREQUEST).',
          },
          delta_init_without_data: {
            type: 'boolean',
            description: 'Request selection, delta only: perform the delta initialization without data transfer (INITSIMU).',
          },
          only_retrieve_last_request: {
            type: 'boolean',
            description: 'Request selection: only retrieve the last request (ONLYLASTREQUEST).',
          },
          only_get_delta_once: {
            type: 'boolean',
            description: 'Request selection, delta only: only get the delta once (DELTAONLYONCE).',
          },
          request_handling: {
            type: 'string',
            enum: ['cancel_no_track', 'cancel_track_first', 'red_write_error_stack', 'green_write_error_stack'],
            description: 'Error handling: what happens to a request with errors. Only the values the server admits for this DTP (ERRORHANDLING). Switching to an error stack sets the error count to 100 if it was 0; switching away sets it to 0 and clears record tracking.',
          },
          number_of_errors_per_package: {
            type: 'number',
            description: 'Error handling: maximum number of errors per package before the request is cancelled. Only with an error stack (request_handling red_* or green_*).',
          },
          track_records: {
            type: 'boolean',
            description: 'Error handling: track records after a failed request. Only with request_handling "cancel_no_track" and when the server admits it (TRACK_RECORDS).',
          },
          hana_execution: {
            type: 'boolean',
            description: 'Runtime: execute the DTP in SAP HANA. Only when the server allows it for this DTP; a DTP executed in SAP HANA has no temporary storage.',
          },
          level_of_detail: {
            type: 'string',
            enum: ['package', 'erroneous_records', 'record'],
            description: 'Runtime: level of detail of the temporary storage (trace by package, erroneous records, or by record). Not available with SAP HANA execution.',
          },
          parallel_processes: {
            type: 'number',
            description: 'Batch manager: number of parallel processes (1..99).',
          },
          batch_class: {
            type: 'string',
            enum: ['high', 'medium', 'low'],
            description: 'Batch manager: job priority (class A, B or C).',
          },
          server_type: {
            type: 'string',
            enum: ['servers', 'group', 'host'],
            description: 'Batch manager: where the parallel jobs run; with "group" or "host", pass server_name.',
          },
          server_name: {
            type: 'string',
            description: 'Batch manager: the server group or host name for server_type "group" or "host"; an empty string clears it.',
          },
          transport_lock_holder: {
            type: 'string',
            description: 'Transport lock holder. The transport request that currently owns the object lock. Required on some systems when updating an existing object.',
          },
        },
        required: ['dtp_name'],
      },
    },
    {
      name: 'bw_get_hierarchy',
      description:
        'Read the hierarchies of a characteristic. Without hierarchy_name: the hierarchies the characteristic ' +
        'has, with version, validity, levels and node count. With hierarchy_name: the tree — every node with its ' +
        'type (text node or characteristic value), name, text and node id, indented by level, and under a ' +
        'time-dependent hierarchy structure the validity of a node that is not valid for all time. Use it to find the ' +
        'node to filter on in bw_query_data, and to read a tree before changing it with bw_update_hierarchy.',
      inputSchema: {
        type: 'object',
        properties: {
          characteristic: { type: 'string', description: 'Characteristic the hierarchies belong to (e.g. "CHARACTERISTIC").' },
          hierarchy_name: { type: 'string', description: 'Hierarchy to read. Omit to list the hierarchies of the characteristic.' },
          version: { type: 'string', enum: ['A', 'M'], description: 'A = active (default where it exists), M = revised version.' },
          format: { type: 'string', enum: ['text', 'raw'], description: '"text" (default) or "raw" for the JSON of the API.' },
        },
        required: ['characteristic'],
      },
    },
    {
      name: 'bw_create_hierarchy',
      description:
        'Create a hierarchy for a characteristic and activate it. The tree is passed nested: a text node ' +
        '{ "text_node": "NAME", "text": "...", "children": [...] } groups other nodes; a value node { "value": "..." } ' +
        'is a value of the characteristic (it may have children too). A value is taken as given, blanks included. ' +
        'Each node appears once. Where the hierarchy structure of the characteristic is time-dependent, a node takes ' +
        '"date_from" and "date_to" (YYYY-MM-DD; default valid for all time) and may appear again for another period. ' +
        'The characteristic must have hierarchies switched on. Not for hierarchies that are time-dependent as a ' +
        'whole or version-dependent.',
      inputSchema: {
        type: 'object',
        properties: {
          characteristic: { type: 'string', description: 'Characteristic with hierarchies switched on (e.g. "CHARACTERISTIC").' },
          hierarchy_name: { type: 'string', description: 'Name of the new hierarchy (e.g. "HIERARCHY_NAME").' },
          description: { type: 'string', description: 'Description of the hierarchy (up to 60 characters).' },
          nodes: {
            type: 'array',
            description:
              'Top-level nodes of the tree, each { text_node, text?, children? } or { value, children? }; ' +
              'date_from/date_to on a node under a time-dependent hierarchy structure.',
            items: { type: 'object' },
          },
          activate: { type: 'boolean', description: 'Activate after saving (default true); false keeps it as revised version.' },
        },
        required: ['characteristic', 'hierarchy_name', 'description', 'nodes'],
      },
    },
    {
      name: 'bw_update_hierarchy',
      description:
        'Change a hierarchy: its description and/or its tree, then activate it. The tree is replaced as a whole, ' +
        'not merged — read it with bw_get_hierarchy, change it, and pass the complete new tree in the same nested ' +
        'form bw_create_hierarchy takes, node validity (date_from, date_to) included where the hierarchy structure ' +
        'is time-dependent. The hierarchy keeps its id, so queries that use it keep working. A change that fails ' +
        'leaves the active version as it was.',
      inputSchema: {
        type: 'object',
        properties: {
          characteristic: { type: 'string', description: 'Characteristic the hierarchy belongs to.' },
          hierarchy_name: { type: 'string', description: 'Hierarchy to change.' },
          description: { type: 'string', description: 'New description (up to 60 characters).' },
          nodes: {
            type: 'array',
            description: 'The complete new tree, as in bw_create_hierarchy. Replaces every node the hierarchy has now.',
            items: { type: 'object' },
          },
          activate: { type: 'boolean', description: 'Activate after saving (default true); false keeps the change as revised version.' },
        },
        required: ['characteristic', 'hierarchy_name'],
      },
    },
    {
      name: 'bw_delete_hierarchy',
      description:
        'Delete a hierarchy of a characteristic. Deletes the active version unless version "M" is given, which ' +
        'discards only a pending revised version. A query that uses the hierarchy no longer finds it.',
      inputSchema: {
        type: 'object',
        properties: {
          characteristic: { type: 'string', description: 'Characteristic the hierarchy belongs to.' },
          hierarchy_name: { type: 'string', description: 'Hierarchy to delete.' },
          version: { type: 'string', enum: ['A', 'M'], description: 'A = the hierarchy (default), M = only its revised version.' },
        },
        required: ['characteristic', 'hierarchy_name'],
      },
    },
    {
      name: 'bw_get_push_schema',
      description:
        'Fetch the JSON schema for an aDSO write interface. ' +
        'Returns field names, data types, and required fields. ' +
        'Use this before bw_push_data to know what fields to include in records.',
      inputSchema: {
        type: 'object',
        properties: {
          adso_name: {
            type: 'string',
            description: 'aDSO technical name (e.g. "ADSO_NAME").',
          },
        },
        required: ['adso_name'],
      },
    },
    {
      name: 'bw_push_data',
      description:
        'Push data records directly into an aDSO inbound table via the SAP BW/4HANA write interface. ' +
        'The aDSO must have write_interface enabled (pushMode="true"). ' +
        'Use bw_get_push_schema first to verify field names and types. ' +
        'Success = HTTP 204 (SAP returns empty body). ' +
        'DATS fields must be formatted as YYYYMMDD strings. INT4 fields as JSON integers.',
      inputSchema: {
        type: 'object',
        properties: {
          adso_name: {
            type: 'string',
            description: 'aDSO technical name (e.g. "ADSO_NAME").',
          },
          records: {
            type: 'array',
            description: 'Array of record objects. Field names must match aDSO field names exactly (uppercase).',
            items: { type: 'object' },
          },
          mode: {
            type: 'string',
            enum: ['one_step', 'messaging'],
            description: 'Push mode. "one_step" (default): implicit request per call. "messaging": uses ?request=MESSAGING param.',
          },
        },
        required: ['adso_name', 'records'],
      },
    },
    {
      name: 'bw_get_query',
      description:
        'Read a BW Query definition — variables, filter, layout (rows/columns/free characteristics), ' +
        'calculated and restricted measures, exceptions, and cell definitions. ' +
        'Structure members are reported with their properties: input readiness and disaggregation ' +
        '(the planning settings), decimals, scaling, sign inversion, constant selection, the local ' +
        'calculation (results / single values as), exception aggregation, position, nested child members and the inverse formulas that make an input-ready ' +
        'formula writable. A member that shows a reusable CKF reports the CKF\'s own exception aggregation ' +
        'separately from the member\'s. ' +
        'Each variable lists where the query uses it — filter, default value, key date, structure member, formula, ' +
        'CKF/RKF, exception, condition, cell or text — or says that no use was found; the settings carry the ' +
        'key date (system date, a fixed date or a variable). ' +
        'Tries the active version first; falls back to the inactive version if not found. ' +
        'format="text" (default): compact human-readable output. format="raw": full parsed JSON.',
      inputSchema: {
        type: 'object',
        properties: {
          query_name: {
            type: 'string',
            description: 'Technical name of the query (e.g. "QUERY_NAME").',
          },
          format: {
            type: 'string',
            enum: ['text', 'raw'],
            description: '"text" (default): structured human-readable output. "raw": full parsed JSON.',
          },
        },
        required: ['query_name'],
      },
    },
    {
      name: 'bw_create_query',
      description:
        'Create a new BW Query (TLOGO ELEM) on an InfoProvider, in package $TMP unless package names another. ' +
        'Without copy_from the query is created empty and consistent (no rows, columns, or key figures yet). ' +
        'With copy_from the new query is created as a full copy of an existing query (layout, filter, ' +
        'variables, key figures); the description parameter still applies to the copy. A copy is always created ' +
        'on the InfoProvider of the source query: infoprovider may be omitted, and another one is refused ' +
        'before anything is created. The infoprovider in the result is read back from the created query. ' +
        'A copy takes over the texts of one language: when the logon language lacks element texts that the ' +
        'master language of the source has, the copy runs in the master language (copy_language, text_notes), ' +
        'and it is refused when each of the two languages lacks texts the other has.',
      inputSchema: {
        type: 'object',
        properties: {
          query_name: {
            type: 'string',
            description: 'Technical name of the query to create (e.g. "QUERY_NAME").',
          },
          infoprovider: {
            type: 'string',
            description:
              'Technical name of the InfoProvider the query is built on (e.g. "PROVIDER_NAME"). ' +
              'Required unless copy_from is given, in which case it is the source query\'s provider and no other is accepted.',
          },
          description: {
            type: 'string',
            description: 'Query description. Defaults to query_name if omitted.',
          },
          copy_from: {
            type: 'string',
            description:
              'Technical name of an existing query to copy (e.g. "QUERY_NAME"). The new query is created ' +
              'as a full copy of its content.',
          },
          package: {
            type: 'string',
            description: 'Package the query is created in (e.g. "ZPACKAGE"). Defaults to $TMP.',
          },
          transport: {
            type: 'string',
            description: 'Transport request number (e.g. DEVK900123). Required for a transportable package.',
          },
        },
        required: ['query_name'],
      },
    },
    {
      name: 'bw_create_variable',
      description:
        'Create a reusable BW Variable, created active and consistent. A characteristic variable ' +
        '(the default) is a filter parameter on a characteristic: processing types UserEntry ' +
        '(manual entry, the default), CustomerExit, Authorization and the current-member flavour ' +
        'of ReplacementPath; it stands for a characteristic value, a hierarchy or hierarchy nodes. ' +
        'A formula variable (variable_type "Formula") stands for a number and is used as a formula ' +
        'operand in bw_update_query_key_figures, bw_create_ckf and bw_update_ckf: no iobj_name, ' +
        'filled by UserEntry or CustomerExit, with a dimension, an optional default value, and a ' +
        'unit (Quantity), a currency (Amount) or either (Price). A text variable (variable_type "Text") ' +
        'is written as &NAME& into a query or member description and replaced at runtime: by ' +
        'replacement path (the default with iobj_name) it shows the key, the external key or the ' +
        'text of that characteristic\'s value and is never ready for input; filled by CustomerExit or ' +
        'UserEntry it takes no iobj_name. The query tools bind a text variable named in a description ' +
        'when they save the query. ' +
        'To keep a variable out of the user\'s variable screen, set ready_for_input false.',
      inputSchema: {
        type: 'object',
        properties: {
          variable_name: {
            type: 'string',
            description: 'Technical name of the variable to create (e.g. "VAR_NAME").',
          },
          iobj_name: {
            type: 'string',
            description: 'Technical name of the InfoObject (characteristic) this variable is based on (e.g. "CHARACTERISTIC"). Must exist in the system. Required for a characteristic variable and for a text or formula variable by replacement path (the characteristic whose value it shows or computes with); leave it out for a formula or text variable filled by CustomerExit or UserEntry.',
          },
          description: {
            type: 'string',
            description: 'Variable description (displayed in query parameter screens).',
          },
          development_class: {
            type: 'string',
            description: 'Package name (e.g. "ZPKG"). Defaults to $TMP if omitted.',
          },
          ready_for_input: {
            type: 'boolean',
            description: 'Whether the variable is shown on the variable screen for user input. Defaults to true, for a text variable only with UserEntry. Set false for a variable that only the customer exit fills. A text variable by replacement path cannot be ready for input.',
          },
          reusable: {
            type: 'boolean',
            description: 'Whether the variable can be reused in multiple queries. Defaults to true.',
          },
          represents: {
            type: 'string',
            enum: ['Interval', 'SingleValue', 'SeveralSingleValues', 'SelectionOption'],
            description: 'Selection type. Interval is a from/to range, SelectionOption allows the full set of comparison operators. Defaults to Interval.',
          },
          processing_type: {
            type: 'string',
            enum: ['UserEntry', 'CustomerExit', 'Authorization', 'ReplacementPath'],
            description: 'How the variable is filled: UserEntry (manual entry by the user, the default), CustomerExit (filled by the exit), Authorization, or ReplacementPath. A characteristic value variable by replacement path either takes the value of another variable (replacement_variable) or, without one, is the current-member variant. A formula variable by replacement path reads its number from the characteristic in iobj_name: its key, or the attribute named in replacement_attribute. Replacement from a query result is not supported.',
          },
          variable_type: {
            type: 'string',
            enum: ['CharacteristicValue', 'Hierarchy', 'HierarchyNodes', 'Formula', 'Text'],
            description: 'What the variable stands for: a characteristic value (default), a whole hierarchy, hierarchy nodes, a number (Formula) or a text (Text). Hierarchy variables still reference a characteristic via iobj_name; formula and text variables always represent a single value.',
          },
          replacement_type: {
            type: 'string',
            enum: ['Key', 'ExternalCharacteristic', 'Name'],
            description: 'Text variables by replacement path, and characteristic value variables replaced from a variable: what is taken of the characteristic value — the key (default), the external key, or its text (Name).',
          },
          replacement_interval: {
            type: 'string',
            enum: ['FromValue', 'ToValue', 'Difference'],
            description: 'Variables by replacement path: for a range, the lower bound (default), the upper bound, or the difference.',
          },
          offset_start: {
            type: 'number',
            description: 'Variables by replacement path: first character of the value taken, counted from 0 (default 0).',
          },
          offset_length: {
            type: 'number',
            description: 'Variables by replacement path: number of characters taken; 0 (default) takes the rest.',
          },
          replacement_variable: {
            type: 'string',
            description: 'The characteristic value variable to read the value from (e.g. "VAR_NAME"). On a text variable by replacement path it must sit on the same characteristic (iobj_name) and replaces the characteristic as the source. On a characteristic value variable with processing_type ReplacementPath it can sit on any characteristic; the new variable then represents a single value and is not ready for input.',
          },
          replacement_attribute: {
            type: 'string',
            description: 'Formula variables by replacement path only: the attribute of the characteristic in iobj_name the number is read from (e.g. "ATTRIBUTE_NAME"). Left out, the key of the characteristic is read.',
          },
          dimension: {
            type: 'string',
            enum: ['Number', 'Amount', 'Quantity', 'Price', 'Quota', 'Date', 'Time'],
            description: 'Formula variables only: what the number stands for. Defaults to Number.',
          },
          default_hierarchy: {
            type: 'string',
            description:
              'Hierarchy variables only (variable_type "Hierarchy"): the hierarchy proposed on the variable screen. ' +
              'It must be a hierarchy of the characteristic.',
          },
          default_node: {
            type: 'object',
            description:
              'Hierarchy node variables only (variable_type "HierarchyNodes"): the node proposed on the variable screen. ' +
              'Hierarchy and node are checked against the characteristic before anything is written.',
              properties: {
                hierarchy: { type: 'string', description: 'Hierarchy of the characteristic the node belongs to (e.g. "HIERARCHY_NAME").' },
                node: { type: 'string', description: 'Name of the node: a text node or a characteristic value of the hierarchy.' },
                node_type: { type: 'string', enum: ['text', 'value'], description: 'Says which node is meant where a text node and a characteristic value share the name.' },
              },
              required: ['hierarchy', 'node'],
          },
          default_values: {
            type: 'array',
            description:
              'Characteristic value variables only: the values proposed on the variable screen. What fits follows ' +
              'represents: one value (SingleValue), one interval (Interval), several values (SeveralSingleValues), ' +
              'or any mix of values, comparisons, intervals and exclusions (SelectionOption). The stored values are ' +
              'read back and reported where they differ from the ones passed.',
            items: {
              type: 'object',
              properties: {
                value: { type: 'string', description: 'The value as the characteristic displays it (a calendar month as "01.2024"); the lower bound of an interval.' },
                high: { type: 'string', description: 'Upper bound; makes the entry an interval.' },
                operator: {
                  type: 'string',
                  enum: ['Equal', 'GreaterEqual', 'GreaterThan', 'LessEqual', 'LessThan'],
                  description: 'Selection option only: comparison for a single value (default Equal).',
                },
                exclude: { type: 'boolean', description: 'Selection option only: exclude the value or interval.' },
              },
              required: ['value'],
            },
          },
          default_value: {
            type: 'number',
            description: 'Formula variables only: the value proposed on the variable screen. BW parses it in the logon user\'s decimal notation, so a fractional value needs read access to that setting (USR01 through ADT DataPreview); without it only whole numbers are accepted.',
          },
          unit: {
            type: 'string',
            description: 'Formula variables only: unit of measure. Required for dimension Quantity (a query cannot be generated without it), optional for Price.',
          },
          currency: {
            type: 'string',
            description: 'Formula variables only: currency key. Required for dimension Amount, optional for Price.',
          },
          input_type: {
            type: 'string',
            enum: ['Optional', 'MandatoryWithInitial', 'MandatoryWithoutInitial'],
            description: 'Whether a value is required: Optional (default), MandatoryWithInitial (entry required, initial value allowed) or MandatoryWithoutInitial (entry required, initial value rejected).',
          },
          master_language: {
            type: 'string',
            description: 'Language code for the descriptions (e.g. "EN", "DE"). Defaults to the BW_LANGUAGE of the connection, otherwise "EN".',
          },
          package: {
            type: 'string',
            description: 'Alias for development_class (for consistency with other tools).',
          },
          transport: {
            type: 'string',
            description: 'Transport request number (e.g. "DEVK900123"). Only needed when the target package is transportable.',
          },
        },
        required: ['variable_name', 'description'],
      },
    },
    {
      name: 'bw_get_variable',
      description:
        'Read a reusable BW Variable: reference characteristic, description, variable type, ' +
        'processing type, selection type, input type, input readiness, reusability, package and ' +
        'InfoArea. Use it after bw_create_variable to confirm what was stored — the modeling API ' +
        'accepts an enum literal it does not know, saves its default and still reports the object ' +
        'as consistent, so a create alone proves nothing about the processing or selection type. ' +
        'Reading the variable through a query does not answer this: a query resolves the technical ' +
        'name of a variable reference, never its definition.',
      inputSchema: {
        type: 'object',
        properties: {
          variable_name: {
            type: 'string',
            description: 'Technical name of the variable (e.g. "VAR_NAME").',
          },
          format: {
            type: 'string',
            enum: ['text', 'raw'],
            description: 'Output format: "text" (default) for the parsed definition, "raw" for the unmodified XML.',
          },
        },
        required: ['variable_name'],
      },
    },
    {
      name: 'bw_update_variable',
      description:
        'Change a reusable BW Variable in place: description, input readiness, input type ' +
        '(optional / mandatory), selection type and processing type, and on a formula variable its ' +
        'default value, unit and currency. The UID stays the same, so ' +
        'references from queries, CKFs and structures survive the change — unlike the ' +
        'delete-and-recreate that was the only correction path before, which BW refuses as soon as ' +
        'anything references the variable, and deleting a query does not remove its reusable ' +
        'components either. The reference characteristic and the variable type cannot be changed: ' +
        'BW accepts such a write, reports it as consistent and keeps the old value, so both are ' +
        'rejected here instead of being sent. Read the result back with bw_get_variable.',
      inputSchema: {
        type: 'object',
        properties: {
          variable_name: { type: 'string', description: 'Technical name of the variable.' },
          description: { type: 'string', description: 'New description.' },
          ready_for_input: {
            type: 'boolean',
            description: 'Whether the variable is shown on the variable screen for user input.',
          },
          input_type: {
            type: 'string',
            enum: ['Optional', 'MandatoryWithInitial', 'MandatoryWithoutInitial'],
            description: 'Whether a value is required: Optional, MandatoryWithInitial (entry required, initial value allowed) or MandatoryWithoutInitial (entry required, initial value rejected).',
          },
          represents: {
            type: 'string',
            enum: ['Interval', 'SingleValue', 'SeveralSingleValues', 'SelectionOption'],
            description: 'Selection type. Interval is a from/to range, SelectionOption allows the full set of comparison operators.',
          },
          processing_type: {
            type: 'string',
            enum: ['UserEntry', 'CustomerExit', 'Authorization', 'ReplacementPath'],
            description: 'How the variable is filled. ReplacementPath is limited to the current-member variant, the same one bw_create_variable writes. A formula variable takes UserEntry or CustomerExit only.',
          },
          default_hierarchy: {
            type: ['string', 'null'],
            description: 'Hierarchy variables only: the hierarchy proposed on the variable screen; null removes it.',
          },
          default_node: {
            type: ['object', 'null'],
            description: 'Hierarchy node variables only: the node proposed on the variable screen; null removes it.',
              properties: {
                hierarchy: { type: 'string', description: 'Hierarchy of the characteristic the node belongs to (e.g. "HIERARCHY_NAME").' },
                node: { type: 'string', description: 'Name of the node: a text node or a characteristic value of the hierarchy.' },
                node_type: { type: 'string', enum: ['text', 'value'], description: 'Says which node is meant where a text node and a characteristic value share the name.' },
              },
              required: ['hierarchy', 'node'],
          },
          default_values: {
            type: ['array', 'null'],
            description:
              'Characteristic value variables only: the values proposed on the variable screen, replacing the ' +
              'current ones; null or [] removes them. What fits follows represents, as in bw_create_variable. ' +
              'A change of represents is refused while the current default values do not fit the new one.',
            items: {
              type: 'object',
              properties: {
                value: { type: 'string', description: 'The value as the characteristic displays it (a calendar month as "01.2024"); the lower bound of an interval.' },
                high: { type: 'string', description: 'Upper bound; makes the entry an interval.' },
                operator: {
                  type: 'string',
                  enum: ['Equal', 'GreaterEqual', 'GreaterThan', 'LessEqual', 'LessThan'],
                  description: 'Selection option only: comparison for a single value (default Equal).',
                },
                exclude: { type: 'boolean', description: 'Selection option only: exclude the value or interval.' },
              },
              required: ['value'],
            },
          },
          default_value: {
            type: ['number', 'null'],
            description: 'Formula variables only: new default value, or null to remove it. A fractional value needs the logon user\'s decimal notation, as in bw_create_variable.',
          },
          unit: {
            type: 'string',
            description: 'Formula variables only: unit of measure (dimension Quantity or Price); an empty string removes it where the dimension allows.',
          },
          currency: {
            type: 'string',
            description: 'Formula variables only: currency key (dimension Amount or Price); an empty string removes it where the dimension allows.',
          },
          transport_request: { type: 'string', description: 'Transport request to record the change in.' },
        },
        required: ['variable_name'],
      },
    },
    {
      name: 'bw_update_query_layout',
      description:
        'Modify an existing BW Query layout: add or remove characteristics in the rows, columns, or ' +
        'free-characteristics area, place them at a position, move a characteristic or a structure within ' +
        'an area or to another one without losing its properties, and add or remove references to reusable ' +
        'structures (a structure is a layout container), turn a referenced structure into one of the query, and ' +
        'replace a structure of the query with a reusable one. All operations are applied in a single save. ' +
        'All names must be technical names (e.g. "IOBJ_NAME", "STRUCTURE_NAME", "QUERY_NAME").',
      inputSchema: {
        type: 'object',
        properties: {
          query_name: {
            type: 'string',
            description: 'Technical name of the query to modify (e.g. "QUERY_NAME").',
          },
          transport: {
            type: 'string',
            description: 'Transport request number (e.g. DEVK900123). Only needed when the query lives on a transportable package; omit for $TMP queries.',
          },
          operations: {
            type: 'array',
            description: 'Layout changes to apply in one save cycle.',
            items: {
              type: 'object',
              properties: {
                action: {
                  type: 'string',
                  enum: ['add', 'remove', 'move', 'add_structure', 'remove_structure', 'dereference_structure', 'replace_structure'],
                  description:
                    'add / remove: add a characteristic to a container or remove it from the layout. ' +
                    'move: move a characteristic (infoobject) or a structure of the query (structure) to ' +
                    'another place — within its area with position / before / after, or to another area ' +
                    'with target; its properties, filter and display attributes stay. ' +
                    'add_structure: add a reference to a reusable structure into rows or columns. ' +
                    'remove_structure: remove a referenced reusable structure. ' +
                    'dereference_structure: turn the referenced reusable structure (structure_name) into a structure ' +
                    'of the query itself, which later changes to the reusable one no longer reach. ' +
                    'replace_structure: put the reusable structure structure_name in the place of a structure of the ' +
                    'query (structure). Members are paired by position, or by what they show and their text; formulas, ' +
                    'cells, exceptions and conditions then point at the counterpart. Refused when the query uses a ' +
                    'member that has none. To save a structure of the query as a new reusable one, use ' +
                    'bw_create_structure with from_query.',
                },
                target: {
                  type: 'string',
                  enum: ['rows', 'columns', 'free'],
                  description:
                    'Target container. Required for "add" (rows, columns, or free) and "add_structure" ' +
                    '(rows or columns); for "move" the area to move to (default: the area the element is in).',
                },
                structure: {
                  type: 'string',
                  enum: ['key_figures', 'characteristics'],
                  description: '"move": move the key figure structure or the characteristic structure instead of a characteristic. "replace_structure": the structure of the query that is replaced.',
                },
                position: {
                  type: 'number',
                  description: '"add" / "move": 1-based place in the target area, counting characteristics and structures; past the end appends. Default: at the end.',
                },
                before: {
                  type: 'string',
                  description: '"add" / "move": place the element before this characteristic of the target area (e.g. "IOBJ_NAME"), or before "key_figures" / "characteristics" for a structure.',
                },
                after: {
                  type: 'string',
                  description: '"add" / "move": as before, but after that element.',
                },
                infoobject: {
                  type: 'string',
                  description: 'Technical name of the characteristic (required for "add" / "remove", for "move" unless structure is given; e.g. "IOBJ_NAME").',
                },
                structure_name: {
                  type: 'string',
                  description:
                    'Technical name of the reusable structure (required for "add_structure", "remove_structure", ' +
                    '"dereference_structure" and "replace_structure", e.g. "STRUCTURE_NAME").',
                },
                description: {
                  type: 'string',
                  description: 'Optional display description for "add". Defaults to the InfoObject name.',
                },
              },
              required: ['action'],
            },
          },
        },
        required: ['query_name', 'operations'],
      },
    },
    {
      name: 'bw_update_query_filter',
      description:
        'Modify the filter of an existing BW Query: the fixed filter and the default values of a ' +
        'characteristic, and the key figure of a query without a key figure structure. A characteristic ' +
        'is restricted by single values with a comparison operator, intervals (via "high"), exclusions ' +
        '(via "exclude"), hierarchy nodes (via "hierarchy"), and variables — as the whole restriction, ' +
        'with an offset, next to fixed values, or as the bounds of an interval. Each operation replaces ' +
        'one list (usage) of one characteristic. A query can also use one reusable filter of its ' +
        'InfoProvider (use_reusable_filter) next to restrictions of its own, and drop it again ' +
        '(remove_reusable_filter). All operations are applied in a single save. ' +
        'All names must be technical names (e.g. "IOBJ_NAME", "QUERY_NAME", "VAR_NAME").',
      inputSchema: {
        type: 'object',
        properties: {
          query_name: {
            type: 'string',
            description: 'Technical name of the query to modify (e.g. "QUERY_NAME").',
          },
          transport: {
            type: 'string',
            description: 'Transport request number (e.g. DEVK900123). Only needed when the query lives on a transportable package; omit for $TMP queries.',
          },
          operations: {
            type: 'array',
            description: 'Filter changes to apply in one save cycle.',
            items: {
              type: 'object',
              properties: {
                action: {
                  type: 'string',
                  enum: ['set_values', 'set_variable', 'set_key_figure', 'remove', 'use_reusable_filter', 'remove_reusable_filter', 'save_as_reusable_filter'],
                  description:
                    'set_values: set the restriction of the characteristic from values, variables and/or ' +
                    'node_variable, replacing what the chosen list held for it. set_variable: restrict the ' +
                    'characteristic with one reusable variable (variable_name). set_key_figure: restrict the ' +
                    'whole query to one key figure (key_figure); only for a query without a key figure ' +
                    'structure. remove: clear the chosen list for the characteristic, or with ' +
                    'infoobject "1KYFNM" the key figure restriction. use_reusable_filter: make the query ' +
                    'use the reusable filter filter_name, in place of one it uses already; the filter must ' +
                    'be defined on the InfoProvider of the query, its variables come along, and the ' +
                    'restrictions of the query itself stay. remove_reusable_filter: take the reusable ' +
                    'filter out of the query. save_as_reusable_filter: create the reusable filter filter_name ' +
                    '(with description) from the fixed filter of the query and make the query use it in place of ' +
                    'those values; default values stay with the query. It stands alone in a call, and needs a ' +
                    'query that restricts no key figure in its filter and uses no reusable filter yet.',
                },
                filter_name: {
                  type: 'string',
                  description:
                    'Technical name of the reusable filter (required for "use_reusable_filter" and ' +
                    '"save_as_reusable_filter", e.g. "FILTER_NAME"). Create one with bw_create_planning_filter, ' +
                    'or from the filter of the query with "save_as_reusable_filter".',
                },
                package: {
                  type: 'string',
                  description: 'save_as_reusable_filter: package of the new filter (default "$TMP").',
                },
                keep_restrictions: {
                  type: 'boolean',
                  description:
                    'remove_reusable_filter: true (default) keeps the restrictions of the reusable filter ' +
                    'as restrictions of the query itself, as the modeling tools do; false drops them.',
                },
                usage: {
                  type: 'string',
                  enum: ['filter', 'default'],
                  description:
                    'Which list the operation works on. filter (default): the fixed filter, which the user ' +
                    'cannot change at runtime. default: the default values, the initial filter state the ' +
                    'user can change; the characteristic must be in the rows, columns or free characteristics.',
                },
                infoobject: {
                  type: 'string',
                  description:
                    'Technical name of the characteristic (e.g. "IOBJ_NAME"). Required for set_values and ' +
                    'remove; for set_variable it is derived from the variable definition and may be omitted.',
                },
                hierarchy: {
                  type: 'string',
                  description:
                    'Technical name of a hierarchy of the characteristic (e.g. "HIER_NAME"). With it the ' +
                    'values are nodes of that hierarchy, checked against it before the save, and the ' +
                    'hierarchy is assigned to the characteristic if it has none. Required with node_variable.',
                },
                node_variable: {
                  type: 'string',
                  description: 'Technical name of a hierarchy node variable restricting the characteristic (set_values, needs hierarchy).',
                },
                variables: {
                  type: 'array',
                  description:
                    'Variables restricting the characteristic (set_values), alone or next to values. Not for ' +
                    'hierarchy node variables (node_variable).',
                  items: {
                    type: 'object',
                    properties: {
                      name: { type: 'string', description: 'Technical name of the variable (e.g. "VAR_NAME").' },
                      operator: {
                        type: 'string',
                        enum: ['Equal', 'GreaterEqual', 'GreaterThan', 'LessEqual', 'LessThan'],
                        description: 'Comparison with the variable value (default Equal).',
                      },
                      offset: {
                        type: 'integer',
                        description: 'Offset added to the variable value (e.g. -1 for the previous period).',
                      },
                      exclude: {
                        type: 'boolean',
                        description: 'If true, the variable value is excluded. Only with the operator Equal.',
                      },
                    },
                    required: ['name'],
                  },
                },
                key_figure: {
                  type: 'string',
                  description: 'Technical name of the key figure (required for "set_key_figure", e.g. "KYF_NAME").',
                },
                description: {
                  type: 'string',
                  description: 'Description shown for key_figure; defaults to its technical name. For "save_as_reusable_filter" the description of the new filter (required).',
                },
                variable_name: {
                  type: 'string',
                  description: 'Technical name of the reusable variable (required for "set_variable", e.g. "VAR_NAME").',
                },
                values: {
                  type: 'array',
                  description:
                    'Filter values (set_values). With hierarchy, each entry is a node given by "value" alone ' +
                    '(plus "node_type"); a node cannot be excluded.',
                  items: {
                    type: 'object',
                    properties: {
                      value: {
                        type: 'string',
                        description:
                          'External (display) value to filter on, in the format the characteristic shows it ' +
                          '(lower bound of an interval). Omitted when "variable" supplies the lower bound.',
                      },
                      operator: {
                        type: 'string',
                        enum: ['Equal', 'GreaterEqual', 'GreaterThan', 'LessEqual', 'LessThan', 'ContainsPattern'],
                        description:
                          'Comparison for a single value (default Equal). ContainsPattern takes a pattern with ' +
                          '"*" and is not available for default values. Not on an interval.',
                      },
                      variable: {
                        type: 'string',
                        description: 'Variable supplying the lower bound of an interval instead of "value" (e.g. "VAR_NAME").',
                      },
                      offset: {
                        type: 'integer',
                        description: 'Offset added to "variable" (e.g. -11).',
                      },
                      high_variable: {
                        type: 'string',
                        description: 'Variable supplying the upper bound of an interval instead of "high".',
                      },
                      high_offset: {
                        type: 'integer',
                        description: 'Offset added to "high_variable".',
                      },
                      node_type: {
                        type: 'string',
                        enum: ['text', 'subtree', 'value'],
                        description:
                          'With hierarchy: which node is meant when several carry the same name — "text" for a ' +
                          'text node, "subtree" for a characteristic value with the nodes below it, "value" for ' +
                          'the characteristic value alone.',
                      },
                      internal_value: {
                        type: 'string',
                        description: 'Internal value for "value". Defaults to value if omitted.',
                      },
                      description: {
                        type: 'string',
                        description: 'Optional description for "value".',
                      },
                      high: {
                        type: 'string',
                        description: 'Upper bound (external value) of an interval. When set, the restriction becomes "Between".',
                      },
                      high_internal_value: {
                        type: 'string',
                        description: 'Internal value for "high". Defaults to high if omitted.',
                      },
                      high_description: {
                        type: 'string',
                        description: 'Optional description for "high".',
                      },
                      exclude: {
                        type: 'boolean',
                        description: 'If true, this restriction is an exclusion ("not equal"). Include and exclude entries may be mixed on one characteristic.',
                      },
                    },
                  },
                },
              },
              required: ['action'],
            },
          },
        },
        required: ['query_name', 'operations'],
      },
    },
    {
      name: 'bw_update_query_key_figures',
      description:
        'Manage the key figure structure and the characteristic structure of an existing BW Query: add basic key figures, add references ' +
        'to reusable CKFs/RKFs (with optional local restrictions), add local formula members (recursive ' +
        'operator/operand tree), set member display and planning properties (decimals, scaling, hidden, ' +
        'sign inversion, input readiness, disaggregation, constant selection, local calculation) and ' +
        'exception aggregation, nest members and place them at a position, and remove members. Restrict members ' +
        'to hierarchy nodes or hierarchy node variables, replace a member\'s restrictions, and move all node ' +
        'restrictions from one hierarchy to another. Duplicate a member, and set the display settings of a ' +
        'structure of the query (visibility, zero suppression). All operations are applied in a single save. ' +
        'Member operations also apply to a reusable key figure structure referenced via ' +
        'bw_update_query_layout add_structure. ' +
        'All names must be technical names (e.g. "IOBJ_NAME", "CKF_NAME", "QUERY_NAME").',
      inputSchema: {
        type: 'object',
        properties: {
          query_name: {
            type: 'string',
            description: 'Technical name of the query to modify (e.g. "QUERY_NAME").',
          },
          transport: {
            type: 'string',
            description: 'Transport request number (e.g. DEVK900123). Only needed when the query lives on a transportable package; omit for $TMP queries.',
          },
          structure_target: {
            type: 'string',
            enum: ['rows', 'columns'],
            description:
              'Container for the key figure structure when it is created by the first add operation ' +
              '(default "columns"), and for the characteristic structure that add_structure creates. ' +
              'Ignored once the structure already exists.',
          },
          structure: {
            type: 'string',
            enum: ['key_figures', 'characteristics'],
            description:
              'Structure the operations address (default "key_figures"). "characteristics" is the second ' +
              'structure of a query, the one without key figures: add_structure creates it; add_selection, ' +
              'add_formula, remove_member, set_member_properties (e.g. hidden or position), ' +
              'set_member_restrictions and switch_hierarchy work on it. A formula there computes with members ' +
              'of that structure, constants and formula variables.',
          },
          operations: {
            type: 'array',
            description: 'Key figure changes to apply in one save cycle.',
            items: {
              type: 'object',
              properties: {
                action: {
                  type: 'string',
                  enum: [
                    'add_key_figure',
                    'add_ckf',
                    'add_rkf',
                    'add_formula',
                    'add_selection',
                    'add_structure',
                    'remove_member',
                    'set_member_properties',
                    'set_member_restrictions',
                    'switch_hierarchy',
                    'duplicate_member',
                    'set_structure_properties',
                  ],
                  description:
                    'add_key_figure: add a basic key figure (infoobject). add_ckf / add_rkf: add a reference ' +
                    'to a reusable calculated / restricted key figure (component_name). add_formula: add a local ' +
                    'formula member (description + formula). remove_member: remove a member matched by member_id, ' +
                    'description, and/or component_name. set_member_properties: change properties, exception ' +
                    'aggregation, the inverse formula, or the place in the structure (parent / position) of a ' +
                    'matched member. add_selection: add a member to the characteristic structure (description + ' +
                    'restrictions). add_structure: create the characteristic structure in structure_target, at ' +
                    'position among the elements already there, with an optional description; follow it with ' +
                    'add_selection / add_formula in the same call. set_member_restrictions: replace or remove the characteristic restrictions of ' +
                    'a matched member, keeping its key figure. switch_hierarchy: move every node restriction ' +
                    '(fixed nodes and node variables) from from_hierarchy to to_hierarchy, in the whole ' +
                    'structure or, with a matcher, in one member. duplicate_member: copy a matched member with ' +
                    'everything nested under it and place the copy right after it; properties apply to the copy ' +
                    '(e.g. a new description). set_structure_properties: set visibility, suppress_zeros and / or technical_name of ' +
                    'the addressed structure; for a referenced reusable structure these belong to that structure ' +
                    '(bw_update_structure). Members are matched at any depth, so a nested ' +
                    'child can be targeted too.',
                },
                visibility: {
                  type: 'string',
                  enum: ['Standard', 'SwitchableViaVariable'],
                  description:
                    '"set_structure_properties": which members are shown — "Standard" (all) or ' +
                    '"SwitchableViaVariable" (chosen at runtime; BW then asks for a technical name on every member).',
                },
                suppress_zeros: {
                  type: 'boolean',
                  description: '"set_structure_properties": whether the zero suppression of the query applies to the structure.',
                },
                technical_name: {
                  type: 'string',
                  description:
                    '"set_structure_properties": technical name of the structure (e.g. "STRUCTURE_NAME"), under the ' +
                    'rules of a member technical_name. Once set it can be changed but not removed.',
                },
                infoobject: {
                  type: 'string',
                  description: 'Basic key figure technical name (required for "add_key_figure", e.g. "IOBJ_NAME").',
                },
                component_name: {
                  type: 'string',
                  description:
                    'Reusable CKF/RKF technical name (required for "add_ckf" / "add_rkf"; optional matcher for ' +
                    '"remove_member" / "set_member_properties", e.g. "CKF_NAME").',
                },
                description: {
                  type: 'string',
                  description:
                    'Member description. Defaults to the key figure / component name on add; required for ' +
                    '"add_formula"; matches the member description on "remove_member" / "set_member_properties". ' +
                    'On "add_structure" the description of the new structure (the server numbers it when omitted).',
                },
                member_id: {
                  type: 'string',
                  description:
                    'Member id matcher for "remove_member" / "set_member_properties". Takes precedence over ' +
                    'description and component_name; use it to disambiguate when those match more than one member.',
                },
                formula: {
                  type: 'object',
                  description:
                    'Formula tree for "add_formula" (recursive). Node forms: ' +
                    '{ "type": "operator", "code": "+|-|*|/|MAX|...", "operands": [node, ...] } ' +
                    '(codes +,-,*,/ are infix, any other code is a prefix function); ' +
                    '{ "type": "member", "description": "..." } or { "type": "member", "member_id": "..." } ' +
                    '(references another structure member); ' +
                    '{ "type": "component", "component_name": "CKF_NAME" } (references the structure member that ' +
                    'wraps that CKF/RKF — the component must already be added as a structure member; a query ' +
                    'formula cannot reference a component id directly); ' +
                    '{ "type": "variable", "variable_name": "VAR_NAME" } (a formula variable — see bw_create_variable; ' +
                    'it is embedded in the query on save, a characteristic variable is refused); ' +
                    '{ "type": "key_figure", "name": "IOBJ_NAME" }; { "type": "constant", "value": "5" }. ' +
                    'Operator codes (BW analytic engine, operand counts enforced): ' +
                    'basic +,- (1-2), *,/ (2); ** power, DIV, MOD (2). ' +
                    'math ABS, CEIL, FLOOR, FRAC, TRUNC, SIGN, SQRT, EXP, LOG, LOG10, MAX0, MIN0 (1); MAX, MIN (2). ' +
                    'percentage %, %A, %_A (2); %CT, %GT, %RT, %XT, %YT (1). ' +
                    'data COUNT, DELTA, NDIV0, NODIM, NOERR, FIX, DATE, TIME, CMR, SUMCT, SUMGT, SUMRT, SUMXT, SUMYT (1). ' +
                    'trig SIN, COS, TAN, SINH, COSH, TANH, ASIN, ACOS, ATAN (1). ' +
                    'boolean NOT (1); AND, OR, XOR and relational <, <=, <>, ==, >, >= (2); IF cond;true;false (3). ' +
                    'LEAF (1): 1 for a single value, 0 for an aggregated value. SCAL, VECT (1, a constant only): the ' +
                    'constant as a scalar that exists where the other operands do, or as a vector that exists like a ' +
                    'posted key figure. ' +
                    'The infix/prefix XML encoding does not matter: BW stores formulas as an execution tree and normalizes ' +
                    'the display, so binary operators (%, **, MOD, relational, boolean) are accepted when emitted as prefix ' +
                    '— tested and confirmed. Only +,-,*,/ are emitted as XML infix.',
                },
                exception_aggregation: {
                  type: 'object',
                  description:
                    'Exception aggregation of a local formula member ("add_formula" only). ' +
                    'Shape: { "type": "AVG", "reference_characteristic": "IOBJ_NAME" } — the same shape ' +
                    'bw_get_query reports per member. Refused on add_key_figure / add_ckf / add_rkf: a ' +
                    'selection member has no calculation step, and the backend drops the setting without ' +
                    'an error. For a CKF set it on the CKF itself with bw_create_ckf / bw_update_ckf — ' +
                    'that is also the only place another CKF referencing it picks the setting up from.',
                  properties: EXCEPTION_AGGREGATION_PROPS,
                  required: ['type'],
                },
                properties: {
                  type: 'object',
                  description:
                    'Member display and planning properties. Accepted on "set_member_properties" and on ' +
                    'every add action. Only the provided fields are changed.',
                  properties: {
                    decimals: { type: 'integer', minimum: 0, maximum: 9, description: 'Number of decimal places (0-9).' },
                    hidden: {
                      description: 'Visibility: "hide", "showAlways", "showNever", or false to restore the default.',
                    },
                    sign_inversion: { type: 'boolean', description: 'Invert the +/- sign.' },
                    exception_aggregation: {
                      description:
                        'Exception aggregation { "type": "AVG", "reference_characteristic": "IOBJ_NAME" }, or false to reset it. ' +
                        'Same fields as the operation-level exception_aggregation; formula members only.',
                      properties: EXCEPTION_AGGREGATION_PROPS,
                    },
                    description: { type: 'string', description: 'New member description text.' },
                    input_mode: {
                      description:
                        'Input readiness — required for a member to be writable in a planning query. ' +
                        '"inputReady" turns input on, "not" turns it explicitly off, false restores the ' +
                        'default (also not input-ready). The lock flag is derived by the backend and is ' +
                        'deliberately not settable.',
                    },
                    disaggregation: {
                      description:
                        'How an entered value is distributed: "copy", "no", "absolute", "delta" (only the ' +
                        'difference to the previous value is distributed), or false to restore the default.',
                    },
                    disaggregation_reference: {
                      type: 'string',
                      description:
                        'Member whose values give the weights of the distribution, by member id or description; ' +
                        'the member itself distributes by its own values. Without it the value is distributed ' +
                        'equally. With disaggregation "absolute" or "delta" only.',
                    },
                    disaggregation_data_extension: {
                      type: 'string',
                      description:
                        'Another member of the structure whose data decides which records the disaggregation ' +
                        'creates, by member id or description. For an input-ready member with a disaggregation ' +
                        'other than "no"; not together with a disaggregation_reference to another member.',
                    },
                    emphasize: { type: 'boolean', description: 'Highlight the values of the member.' },
                    node_expanded: {
                      type: 'boolean',
                      description: 'Whether a member with child members starts expanded (true) or collapsed (false).',
                    },
                    technical_name: {
                      description:
                        'Technical name of the member (e.g. "MEMBER_NAME"): letters, digits, "_" and "/", at most ' +
                        '30 characters, unique in the query. false removes it.',
                    },
                    calculation_priority: {
                      type: 'integer',
                      minimum: 0,
                      maximum: 999,
                      description:
                        'Formula members only: priority of the formula in the symmetrical calculation mode of a ' +
                        'planning query. A query is in that mode once an input-ready formula carries an inverse ' +
                        'formula on itself (inverse with the formula as target, which can be given in the same ' +
                        'operation); it is refused otherwise.',
                    },
                    constant_selection: {
                      type: 'boolean',
                      description: 'Constant selection on the member itself.',
                    },
                    scaling: {
                      description: 'Scaling as a power of ten, 0-9 (3 = thousands), or false to restore the default.',
                    },
                    currency_conversion: {
                      description:
                        'Currency translation of the member, or false to remove it. type names the currency translation type; only ' +
                        'the types usable on the InfoProvider of the query are accepted. A type that defines its ' +
                        'target itself takes nothing else. A type that leaves the target open needs target (a fixed ' +
                        'currency key) or target_variable (a variable on 0CURRENCY). Variables the type is defined ' +
                        'with are embedded in the query automatically. Query structure members only.',
                      properties: {
                        type: { type: 'string' },
                        target: { type: 'string' },
                        target_variable: { type: 'string' },
                      },
                    },
                    unit_conversion: {
                      description:
                        'Unit conversion of the member, or false to remove it. type names the unit conversion type; only ' +
                        'the types usable on the InfoProvider of the query are accepted. A type that defines its ' +
                        'target itself takes nothing else. A type that leaves the target open needs target (a fixed ' +
                        'unit key) or target_variable (a variable on 0UNIT). Variables the type is defined ' +
                        'with are embedded in the query automatically. Query structure members only.',
                      properties: {
                        type: { type: 'string' },
                        target: { type: 'string' },
                        target_variable: { type: 'string' },
                      },
                    },
                    calculation: {
                      description:
                        'Local calculation of the member, or false to restore the default. Fields not given keep ' +
                        'their current value. result_as ("calculate results as"): blank, summation, maximum, ' +
                        'mininum (the model\'s spelling of minimum), detValuesCounter, detValuesCounterNonEmpty, ' +
                        'average, averageNonEmpty, standardDeviation, variance, hide, firstValue, lastValue, ' +
                        'summationRoundedValues. single_values_as ("calculate single values as"): blank, minimum, ' +
                        'maximum, detValuesCounter, detValuesCounterNonEmpty, movingAverage, movingAverageNonEmpty ' +
                        '(read back as movingAverage), normalizeNGLR, normalizeOverall, normalizeUnrestOverall, ' +
                        'rankNumber, olympicRankNumber, hide. apply_to_result: use the calculated single values ' +
                        'for the result (false is what the modeling tools write). cumulation: show values cumulated. ' +
                        'aggr_direction: direction of cumulation and of the single value calculations, blank ' +
                        '(default), alongRows or alongColumns.',
                      properties: {
                        result_as: { type: 'string' },
                        single_values_as: { type: 'string' },
                        apply_to_result: { type: 'boolean' },
                        cumulation: { type: 'boolean' },
                        aggr_direction: { type: 'string', enum: ['blank', 'alongRows', 'alongColumns'] },
                      },
                    },
                    formula_collision: {
                      type: 'string',
                      enum: ['none', 'this', 'other'],
                      description:
                        'Formula members only: which formula applies in a cell where this formula meets a formula of ' +
                        'the other structure — "this" one, the "other" one, or "none" for the default order.',
                    },
                  },
                },
                parent: {
                  type: 'string',
                  description:
                    'Nest the member under this one, by member id or description. On an add action the new ' +
                    'member is created as a child; on "set_member_properties" an existing member is moved ' +
                    'there. A member that is already nested can be moved to a different parent or reordered ' +
                    'within its parent, but cannot be lifted back to the top level — remove and re-add it ' +
                    'for that.',
                },
                position: {
                  type: 'integer',
                  minimum: 0,
                  description:
                    'Position among the siblings (0 inserts before the first). Appends when omitted. ' +
                    'On "set_member_properties" without "parent" the member stays on its current level. ' +
                    'On "add_structure" the position among the characteristics and the key figure structure ' +
                    'already in the target container (0 places the new structure first).',
                },
                inverse: {
                  type: 'object',
                  description:
                    'Inverse formula of an input-ready formula member (for "add_formula" and ' +
                    '"set_member_properties"). Without it the backend refuses input readiness on a formula ' +
                    'while still storing the flag, leaving a member that cannot be planned on.',
                  properties: {
                    target: {
                      type: 'string',
                      description:
                        'Member an entered value is written back to, by member id or description — ' +
                        'normally the plannable child of the formula. The backend wants one inverse formula per ' +
                        'input-ready operand; add them one call entry at a time. The formula itself as target ' +
                        'puts the query into symmetrical calculation mode.',
                    },
                    formula: {
                      type: 'object',
                      description:
                        'How the written-back value is derived; same node shape as "formula". Defaults to a ' +
                        'reference to the formula member itself.',
                    },
                    description: {
                      type: 'string',
                      description: 'Description of the inverse formula member.',
                    },
                  },
                  required: ['target'],
                },
                restrictions: {
                  type: 'array',
                  description:
                    'Local restrictions on the member. Each entry restricts one characteristic; the value ' +
                    'schema matches bw_update_query_filter set_values. Optional on the add actions; required on ' +
                    '"add_selection" and "set_member_restrictions". On "set_member_restrictions" an entry ' +
                    'replaces the member\'s restriction on that characteristic, and an entry without values, ' +
                    'variables and node_variable removes it. A characteristic can be restricted in only one of the two ' +
                    'structures of a query.',
                  items: MEMBER_RESTRICTION_ITEM,
                },
                from_hierarchy: {
                  type: 'string',
                  description: 'Hierarchy whose node restrictions are moved ("switch_hierarchy", e.g. "HIERARCHY_NAME").',
                },
                to_hierarchy: {
                  type: 'string',
                  description: 'Hierarchy the node restrictions are moved to ("switch_hierarchy", e.g. "HIERARCHY_NAME").',
                },
                node_map: {
                  type: 'object',
                  additionalProperties: { type: 'string' },
                  description:
                    'Node renames for "switch_hierarchy", old node name to new node name, for nodes named ' +
                    'differently in the new hierarchy. Nodes not listed keep their name. A node keeps its kind ' +
                    '(text node, characteristic value with its subtree or alone) where the new hierarchy has the name as that kind; a node ' +
                    'that changes its kind is listed in node_kind_changed of the result, with a warning.',
                },
                hierarchy_version: {
                  type: 'string',
                  description: '"switch_hierarchy": hierarchy version of the switched restrictions. Omitted, they keep the one they have.',
                },
                hierarchy_date: {
                  type: 'string',
                  description:
                    '"switch_hierarchy": key date of the switched restrictions (YYYYMMDD or YYYY-MM-DD), also the date ' +
                    'the new hierarchy is checked on. Omitted, they keep the one they have.',
                },
              },
              required: ['action'],
            },
          },
        },
        required: ['query_name', 'operations'],
      },
    },
    {
      name: 'bw_update_query_settings',
      description:
        'Change query-level display and behaviour settings of an existing BW Query (description, zero ' +
        'suppression, key date, remote access, result position, sign presentation, zero presentation, universal ' +
        'display hierarchy, document links, runtime properties such as read mode and cache mode, and related flags). ' +
        'Only the provided settings are applied in a single save. ' +
        'The InfoProvider, technical name, and package cannot be changed. ' +
        'All names must be technical names (e.g. "QUERY_NAME").',
      inputSchema: {
        type: 'object',
        properties: {
          query_name: {
            type: 'string',
            description: 'Technical name of the query to modify (e.g. "QUERY_NAME").',
          },
          transport: {
            type: 'string',
            description: 'Transport request number (e.g. DEVK900123). Only needed when the query lives on a transportable package; omit for $TMP queries.',
          },
          description: { type: 'string', description: 'Query description text.' },
          zero_suppression_rows: { type: 'boolean', description: 'Suppress zero-value rows.' },
          zero_suppression_columns: { type: 'boolean', description: 'Suppress zero-value columns.' },
          zero_suppression_mode: {
            type: 'string',
            enum: ['forResultsOnly', 'forAllValues'],
            description:
              'What the zero suppression looks at: a row or column goes when its result is zero, or only when ' +
              'all its values are zero. Kept only while the suppression of rows or columns is on.',
          },
          key_date: {
            type: 'string',
            description: 'Key date of the query: "system" for the system date, or a fixed date as YYYYMMDD or YYYY-MM-DD.',
          },
          key_date_variable: {
            type: 'string',
            description:
              'Single value variable on 0CALDAY that supplies the key date (e.g. "VAR_NAME"). It is embedded in the ' +
              'query; the variable used before is taken out when nothing else uses it. Not together with key_date.',
          },
          rfc_enabled: { type: 'boolean', description: 'Remote access by OLE DB for OLAP.' },
          easy_query: { type: 'boolean', description: 'Remote access as Easy Query.' },
          odata_support: {
            type: 'boolean',
            description: 'Remote access by OData. Switching it on starts the generation of the gateway service for the query.',
          },
          hana_view: {
            type: 'boolean',
            description:
              'External SAP HANA view for the query; needs a provider that has one itself. A remote access switch ' +
              'the backend does not take over is listed in not_applied.',
          },
          result_position_top: { type: 'boolean', description: 'Place the result row on top.' },
          result_position_left: { type: 'boolean', description: 'Place the result column on the left.' },
          sign_presentation: {
            type: 'string',
            enum: ['inFrontOf', 'behind', 'inBrackets'],
            description: 'Where the minus sign of a negative value is shown: in front of the number, behind it, or the number in brackets.',
          },
          suppress_repeated_key_values: { type: 'boolean', description: 'Suppress repeated key values.' },
          show_scaling_factor: { type: 'boolean', description: 'Show the scaling factor.' },
          adjust_formatting: { type: 'boolean', description: 'Adjust formatting.' },
          used_as_infoprovider: {
            type: 'boolean',
            description:
              'Release the query as an InfoProvider. Required before the query can be the template of an Open Hub ' +
              'Destination or the source of a transformation.',
          },
          zero_presentation_kind: {
            type: 'string',
            enum: ['withCurrency', 'withoutCurrency', 'asSpace', 'custom'],
            description: 'How a zero is shown: with or without its currency or unit, as an empty cell, or as the text in zero_presentation_custom_value.',
          },
          zero_presentation_custom_value: { type: 'string', description: 'Custom value shown for zeros.' },
          hierarchy_display_rows: {
            type: 'object',
            description: 'Universal display hierarchy for rows.',
            properties: {
              active: { type: 'boolean', description: 'Whether the display hierarchy is active.' },
              level: { type: 'integer', minimum: 0, description: 'Display level (written two-digit).' },
            },
          },
          hierarchy_display_columns: {
            type: 'object',
            description: 'Universal display hierarchy for columns.',
            properties: {
              active: { type: 'boolean', description: 'Whether the display hierarchy is active.' },
              level: { type: 'integer', minimum: 0, description: 'Display level (written two-digit).' },
            },
          },
          document_links: {
            type: 'object',
            description: 'Document link visibility.',
            properties: {
              info_provider: { type: 'boolean', description: 'Show InfoProvider document links.' },
              master_data: { type: 'boolean', description: 'Show master data document links.' },
              meta_data: { type: 'boolean', description: 'Show metadata document links.' },
            },
          },
          planning_input_mode: { type: 'boolean', description: 'Open the query in change mode, so that input-ready cells accept values right away. Only for a query on a provider that supports planning.' },
          planning_new_lines: { type: 'boolean', description: 'Offer new lines on every level of the drilldown.' },
          planning_read_posted: { type: 'boolean', description: 'Always disaggregate to all valid combinations.' },
          variable_order: {
            type: 'array',
            items: { type: 'string' },
            description:
              'Order of the variables on the variable screen, as technical names (e.g. ["VARIABLE_A", "VARIABLE_B"]). ' +
              'Variables that are not named follow in their current order.',
          },
          runtime_properties: {
            type: 'object',
            description:
              'Runtime properties the query overrides; every property not set follows the InfoProvider. A value sets ' +
              'the override, null removes it. An empty object {} saves nothing and lists every property the query ' +
              'offers with its values, their meaning and the default. Properties: integrity_profile, read_mode ' +
              '("A" all data at once, "X" on navigation, "H" on navigation and hierarchy expansion), cache_mode ' +
              '("I" inactive, "0" local, "D" database), cache_usage_mode, cache_despite_virtual_characteristics, ' +
              'hana_operations, materialize_intermediate_result, force_calculation_scenario, ' +
              'use_selection_of_structure_elements, read_child_members, olap_effort, optimization_mode, ' +
              'optimization_periods, high_precision, no_parallel_processing, formula_after_aggregation, ' +
              'generation_log, statistic_detail_level, document_support, document_store. ' +
              'Switches take true or false, the others the ' +
              'value codes of the system. The values are checked against the rules of the system, including how ' +
              'one property narrows another (an integrity profile fixes read mode and cache mode, for example).',
          },
        },
        required: ['query_name'],
      },
    },
    {
      name: 'bw_update_query_cells',
      description:
        'Manage the cell definitions of an existing BW Query that has two structures (one on each axis): ' +
        'add reference cells (make the value at an intersection of a member of each structure addressable), ' +
        'add formula cells or selection cells at an intersection, add help cells (formula or selection cells ' +
        'outside the grid, used as reusable operands such as a unit-free denominator), change a cell\'s formula, ' +
        'selection, description and display, calculation and planning properties, duplicate cells, remove ' +
        'cells, and decide which setting wins where a member of one structure meets a member of the other ' +
        '(prioritize). Members and cells are addressed by description or id; bw_get_query lists the existing ' +
        'cells with the member descriptions they sit on, and the priorities. ' +
        'All operations are applied in a single save.',
      inputSchema: {
        type: 'object',
        properties: {
          query_name: {
            type: 'string',
            description: 'Technical name of the query to modify (e.g. "QUERY_NAME").',
          },
          transport: {
            type: 'string',
            description: 'Transport request number (e.g. DEVK900123). Only needed when the query lives on a transportable package; omit for $TMP queries.',
          },
          operations: {
            type: 'array',
            description: 'Cell changes, applied in order in one save cycle. A later operation can reference a cell an earlier one added, by its description.',
            items: {
              type: 'object',
              properties: {
                action: {
                  type: 'string',
                  enum: [
                    'add_reference_cell', 'add_formula_cell', 'add_selection_cell', 'add_help_cell',
                    'update_cell', 'duplicate_cell', 'remove_cell', 'prioritize',
                  ],
                  description:
                    'add_reference_cell: a ReferenceCell at row_member × column_member. ' +
                    'add_formula_cell: a FormulaCell at row_member × column_member (formula required). ' +
                    'add_selection_cell: a SelectionCell at row_member × column_member, which replaces what the two ' +
                    'members select there (key_figure required, optional restrictions). ' +
                    'add_help_cell: a help cell outside the grid, either a formula cell (formula) or a selection ' +
                    'cell (key_figure, optional restrictions); description required. ' +
                    'update_cell: change formula, key_figure / restrictions (selection cell), description, decimals, ' +
                    'scaling or properties of the cell given by cell, or by row_member × column_member. ' +
                    'duplicate_cell: copy that cell to to_row_member × to_column_member, or as a help cell ' +
                    '(as_help_cell). remove_cell: remove that cell; refused while another cell\'s formula ' +
                    'references it. prioritize: move members and/or cells to the top of the priority list of ' +
                    'property, so that their setting applies where it meets another one.',
                },
                row_member: {
                  type: 'string',
                  description:
                    'Member of one of the two structures, by description or id (members at any depth). ' +
                    'Together with column_member it names an intersection; which one lies on rows or columns ' +
                    'does not matter, they must belong to different structures.',
                },
                column_member: {
                  type: 'string',
                  description: 'Member of the other structure, by description or id.',
                },
                cell: {
                  type: 'string',
                  description: 'Existing cell for update_cell / duplicate_cell / remove_cell, by description or id.',
                },
                description: {
                  type: 'string',
                  description: 'Cell description. Optional for grid cells (the server then numbers them), required for help cells.',
                },
                formula: {
                  type: 'object',
                  description:
                    'Cell formula tree (recursive). A cell formula references cells only. Node forms: ' +
                    '{ "type": "operator", "code": "+|-|*|/|NOERR|NODIM|NDIV0|...", "operands": [node, ...] } ' +
                    '(same operator catalog and operand counts as bw_update_query_key_figures add_formula); ' +
                    '{ "type": "cell", "cell": "..." } for an existing cell (help cell or grid cell) by description or id; ' +
                    '{ "type": "cell", "row_member": "...", "column_member": "..." } for the value at an intersection — ' +
                    'its reference cell is created when the intersection has no cell yet; ' +
                    '{ "type": "constant", "value": "100" }.',
                },
                key_figure: {
                  type: 'string',
                  description: 'Selection cell: technical name of the key figure it reads (e.g. "IOBJ_NAME").',
                },
                restrictions: {
                  type: 'array',
                  description:
                    'Selection cell: characteristic restrictions, same shape as in bw_update_query_key_figures. ' +
                    'With update_cell they replace the existing restrictions.',
                  items: {
                    type: 'object',
                    properties: {
                      infoobject: { type: 'string', description: 'Characteristic technical name.' },
                      variables: {
                        type: 'array',
                        description:
                          'Variables restricting the characteristic, alone or next to values (e.g. the month ' +
                          'before the one entered: offset -1). They are embedded in the query on save. Not for ' +
                          'hierarchy node variables.',
                        items: {
                          type: 'object',
                          properties: {
                            name: { type: 'string', description: 'Technical name of the variable (e.g. "VAR_NAME").' },
                            operator: {
                              type: 'string',
                              enum: ['Equal', 'GreaterEqual', 'GreaterThan', 'LessEqual', 'LessThan'],
                              description: 'Comparison with the variable value (default Equal).',
                            },
                            offset: { type: 'integer', description: 'Offset added to the variable value (e.g. -1).' },
                            exclude: { type: 'boolean', description: 'If true, the variable value is excluded. Only with the operator Equal.' },
                          },
                          required: ['name'],
                        },
                      },
                      values: {
                        type: 'array',
                        items: {
                          type: 'object',
                          properties: {
                            value: { type: 'string' },
                            internal_value: { type: 'string', description: 'Internal value for "value". Defaults to value if omitted.' },
                            high: { type: 'string', description: 'Upper bound of an interval.' },
                            high_internal_value: { type: 'string', description: 'Internal value for "high". Defaults to high if omitted.' },
                            exclude: { type: 'boolean' },
                            operator: {
                              type: 'string',
                              enum: ['Equal', 'GreaterEqual', 'GreaterThan', 'LessEqual', 'LessThan', 'ContainsPattern'],
                              description: 'Comparison for a single value (default Equal). Not on an interval or a node.',
                            },
                            variable: {
                              type: 'string',
                              description: 'Variable supplying the lower bound of an interval instead of "value" (e.g. "VAR_NAME").',
                            },
                            offset: { type: 'integer', description: 'Offset added to "variable" (e.g. -11).' },
                            high_variable: {
                              type: 'string',
                              description: 'Variable supplying the upper bound of an interval instead of "high".',
                            },
                            high_offset: { type: 'integer', description: 'Offset added to "high_variable".' },
                          },
                        },
                      },
                    },
                    required: ['infoobject'],
                  },
                },
                decimals: {
                  description: 'Decimal places 0-9 for the cell, or false to return to the default.',
                },
                scaling: {
                  description: 'Scaling factor as a power of ten 0-9 for the cell, or false to return to the default.',
                },
                properties: {
                  type: 'object',
                  description:
                    'Display, calculation and planning properties of the cell, with the keys and values of the ' +
                    'member properties of bw_update_query_key_figures: hidden, emphasize, sign_inversion, scaling, ' +
                    'decimals, calculation, input_mode, disaggregation, disaggregation_reference (another cell, or ' +
                    'the cell itself), currency_conversion, unit_conversion, technical_name, exception_aggregation ' +
                    '(formula cell only), constant_selection (selection cell only). A property set here moves the ' +
                    'cell to the top of the priority list of that property.',
                },
                to_row_member: {
                  type: 'string',
                  description: 'duplicate_cell: member of one structure the copy sits on, with to_column_member.',
                },
                to_column_member: {
                  type: 'string',
                  description: 'duplicate_cell: member of the other structure the copy sits on.',
                },
                as_help_cell: {
                  type: 'boolean',
                  description:
                    'duplicate_cell: copy a formula or selection cell as a help cell instead; description names ' +
                    'the copy (default: the description with " (copy)").',
                },
                members: {
                  type: 'array',
                  items: { type: 'string' },
                  description: 'prioritize: structure members whose setting is to win, by description or id.',
                },
                cells: {
                  type: 'array',
                  items: { type: 'string' },
                  description: 'prioritize: cells whose setting is to win, by description or id.',
                },
                property: {
                  type: 'string',
                  enum: [
                    'all', 'scaling', 'decimals', 'sign_inversion', 'emphasize', 'formula_collision', 'single_values_as',
                    'cumulation', 'result_as', 'input_mode', 'disaggregation', 'currency_conversion', 'unit_conversion',
                    'conversion_target',
                  ],
                  description: 'prioritize: the property whose priority list is changed (default "all").',
                },
                reset_cells: {
                  type: 'boolean',
                  description:
                    'prioritize with members: also set that property of the grid cells on those members back to ' +
                    'the default, so that no cell overrides the member.',
                },
              },
              required: ['action'],
            },
          },
        },
        required: ['query_name', 'operations'],
      },
    },
    {
      name: 'bw_copy_query_component',
      description:
        'Save a reusable query component under a new name: a restricted key figure, a calculated key figure, ' +
        'a structure, a variable or a filter. The copy is a component of its own with the same definition on the ' +
        'same InfoProvider; variables and key figures the source refers to are referred to by the copy as well, ' +
        'not copied. A query is copied with bw_create_query and copy_from.',
      inputSchema: {
        type: 'object',
        properties: {
          type: {
            type: 'string',
            enum: ['rkf', 'ckf', 'structure', 'variable', 'filter'],
            description: 'What the source is.',
          },
          source_name: {
            type: 'string',
            description: 'Technical name of the component to copy (e.g. "COMPONENT_NAME").',
          },
          target_name: {
            type: 'string',
            description: 'Technical name of the copy; must not exist yet.',
          },
          description: {
            type: 'string',
            description: 'Description of the copy; defaults to the description of the source.',
          },
          package: {
            type: 'string',
            description: 'Package of the copy (default "$TMP").',
          },
          transport_request: {
            type: 'string',
            description: 'Transport request, required for a transportable package.',
          },
        },
        required: ['type', 'source_name', 'target_name'],
      },
    },
    {
      name: 'bw_generate_query',
      description:
        'Generate the runtime object of a query again, as "Generate Query" does in the modeling tools — ' +
        'for a query whose generated program is outdated or broken. Nothing in the definition changes.',
      inputSchema: {
        type: 'object',
        properties: {
          query_name: {
            type: 'string',
            description: 'Technical name of the query (e.g. "QUERY_NAME").',
          },
        },
        required: ['query_name'],
      },
    },
    {
      name: 'bw_update_query_exceptions',
      description:
        'Manage the exceptions (alert levels that colour data cells) of an existing BW Query: add exceptions ' +
        'with thresholds per alert level, change them, duplicate them, and remove them. An exception is evaluated on the data ' +
        'cells of one member per structure or on all elements of a structure, and can colour the evaluated ' +
        'cell or other cells. Members and exceptions are addressed by description or id; bw_get_query lists ' +
        'the existing exceptions. for_each_member creates the same exception once per listed member. ' +
        'cell_restrictions narrow the exception per characteristic of the query (totals only, one value, one ' +
        'hierarchy level). ' +
        'All operations are applied in a single save.',
      inputSchema: {
        type: 'object',
        properties: {
          query_name: {
            type: 'string',
            description: 'Technical name of the query to modify (e.g. "QUERY_NAME").',
          },
          transport: {
            type: 'string',
            description: 'Transport request number (e.g. DEVK900123). Only needed when the query lives on a transportable package; omit for $TMP queries.',
          },
          operations: {
            type: 'array',
            description: 'Exception changes, applied in order in one save cycle.',
            items: {
              type: 'object',
              properties: {
                action: {
                  type: 'string',
                  enum: ['add_exception', 'update_exception', 'remove_exception', 'duplicate_exception'],
                  description:
                    'add_exception: a new exception (description and thresholds required). ' +
                    'update_exception: change the exception given by exception; only the fields passed change, ' +
                    'thresholds and cell_restrictions each replace their whole list. remove_exception: remove ' +
                    'that exception. duplicate_exception: a copy of that exception, appended after the others.',
                },
                exception: {
                  type: 'string',
                  description:
                    'Existing exception by description or id (update_exception, remove_exception, duplicate_exception).',
                },
                description: {
                  type: 'string',
                  description: 'Text of the exception. duplicate_exception: text of the copy (default: the text with " (copy)").',
                },
                thresholds: {
                  type: 'array',
                  description: 'One entry per threshold, e.g. GreaterThan 0 → Good1 and LessThan 0 → Bad1.',
                  items: {
                    type: 'object',
                    properties: {
                      alert_level: {
                        type: 'string',
                        enum: ['Good1', 'Good2', 'Good3', 'Critical1', 'Critical2', 'Critical3', 'Bad1', 'Bad2', 'Bad3'],
                      },
                      operator: {
                        type: 'string',
                        enum: ['Equal', 'NotEqualTo', 'LessThan', 'LessEqual', 'GreaterThan', 'GreaterEqual', 'Between', 'NotBetween'],
                      },
                      value: { type: ['number', 'string'], description: 'Threshold value; the low bound with Between / NotBetween.' },
                      to_value: { type: ['number', 'string'], description: 'High bound with Between / NotBetween.' },
                      variable: { type: 'string', description: 'Formula variable instead of value (technical name).' },
                      to_variable: { type: 'string', description: 'Formula variable instead of to_value.' },
                    },
                    required: ['alert_level', 'operator'],
                  },
                },
                defined_on: {
                  type: 'array',
                  items: { type: 'string' },
                  description:
                    'Members the exception is evaluated on, by description or id, at most one per structure. ' +
                    'A structure without a member here: all its elements. Default: all elements of both structures.',
                },
                display_on: {
                  type: 'array',
                  items: { type: 'string' },
                  description:
                    'Members whose cells show the alert, at most one per structure. A structure without a member ' +
                    'here shows it on the evaluated element (or on all elements with display_all_elements).',
                },
                display_all_elements: {
                  type: 'boolean',
                  description: 'Structures without a display_on member show the alert on all their elements.',
                },
                active: { type: 'boolean', description: 'Exception active (default true).' },
                evaluate_before_calculations: {
                  type: 'boolean',
                  description: 'Evaluate before list calculations such as result calculations (default true).',
                },
                affects_data_cells: { type: 'boolean', description: 'Show the alert in data cells (default true).' },
                cell_restrictions: {
                  type: 'array',
                  description:
                    'The cells the exception applies to, one entry per characteristic at most. The list replaces ' +
                    'the existing one; an empty list removes all restrictions.',
                  items: {
                    type: 'object',
                    properties: {
                      infoobject: {
                        type: 'string',
                        description:
                          'A characteristic in the rows, columns or free characteristics of the query (e.g. "IOBJ_NAME").',
                      },
                      operator: {
                        type: 'string',
                        enum: ['Everything', 'TotalsOnly', 'EverythingExceptTotals', 'FixedValue', 'Level'],
                        description:
                          'Everything: all cells of the characteristic. TotalsOnly: result rows only. ' +
                          'EverythingExceptTotals: all but the result rows. FixedValue: the cells of one ' +
                          'characteristic value. Level: the cells of one hierarchy level.',
                      },
                      value: {
                        type: ['number', 'string'],
                        description: 'FixedValue: the characteristic value. Level: the hierarchy level as a whole number.',
                      },
                      variable: {
                        type: 'string',
                        description: 'FixedValue only: a characteristic value variable on the characteristic instead of value.',
                      },
                    },
                    required: ['infoobject', 'operator'],
                  },
                },
                other_characteristics: {
                  type: 'string',
                  enum: ['Everything', 'TotalsOnly'],
                  description:
                    'How the exception applies to the characteristics without a cell restriction: all their cells ' +
                    '(default) or their result rows only.',
                },
                characteristic_cells: {
                  type: ['string', 'boolean'],
                  enum: ['Rows', 'Columns', 'RowsAndColumns', false],
                  description:
                    'Show the alert in the characteristic cells of that axis as well; false switches it off (default).',
                },
                for_each_member: {
                  type: 'array',
                  items: { type: 'string' },
                  description:
                    'add_exception only: create one exception per listed member, each evaluated on that member ' +
                    '(and on the defined_on member of the other structure); the member description is appended ' +
                    'to the exception text.',
                },
              },
              required: ['action'],
            },
          },
        },
        required: ['query_name', 'operations'],
      },
    },
    {
      name: 'bw_update_query_conditions',
      description:
        'Manage the conditions of an existing BW Query: a condition keeps only the rows or columns whose key ' +
        'figure values meet its parameters, such as the ten largest or everything above a threshold. Add ' +
        'conditions, change them, and remove them. A parameter looks at one member per structure and compares ' +
        'it with a value or a formula variable. Members and conditions are addressed by description or id; ' +
        'bw_get_query lists the existing conditions. All operations are applied in a single save.',
      inputSchema: {
        type: 'object',
        properties: {
          query_name: {
            type: 'string',
            description: 'Technical name of the query to modify (e.g. "QUERY_NAME").',
          },
          transport: {
            type: 'string',
            description: 'Transport request number (e.g. DEVK900123). Only needed when the query lives on a transportable package; omit for $TMP queries.',
          },
          operations: {
            type: 'array',
            description: 'Condition changes, applied in order in one save cycle.',
            items: {
              type: 'object',
              properties: {
                action: {
                  type: 'string',
                  enum: ['add_condition', 'update_condition', 'remove_condition'],
                  description:
                    'add_condition: a new condition (description and parameters required). ' +
                    'update_condition: change the condition given by condition; only the fields passed change, ' +
                    'parameters replace the whole list. remove_condition: remove that condition.',
                },
                condition: {
                  type: 'string',
                  description: 'Existing condition by description or id (update_condition, remove_condition).',
                },
                description: { type: 'string', description: 'Text of the condition.' },
                parameters: {
                  type: 'array',
                  description: 'One entry per parameter, e.g. TopN 10 on a key figure. Several parameters must all be met.',
                  items: {
                    type: 'object',
                    properties: {
                      members: {
                        type: 'array',
                        items: { type: 'string' },
                        description:
                          'The structure member the parameter looks at, by description or id. A query with two ' +
                          'structures needs one member of each.',
                      },
                      operator: {
                        type: 'string',
                        enum: [
                          'Equal', 'NotEqualTo', 'LessThan', 'GreaterThan', 'LessEqual', 'GreaterEqual', 'Between', 'NotBetween',
                          'TopN', 'BottomN', 'Top%', 'Bottom%', 'TopSUM', 'BottomSUM',
                        ],
                      },
                      value: { type: ['number', 'string'], description: 'Value, count or percentage; the low bound with Between / NotBetween.' },
                      to_value: { type: ['number', 'string'], description: 'High bound with Between / NotBetween.' },
                      variable: { type: 'string', description: 'Formula variable instead of value (technical name).' },
                      to_variable: { type: 'string', description: 'Formula variable instead of to_value.' },
                    },
                    required: ['members', 'operator'],
                  },
                },
                assignment: {
                  type: 'string',
                  enum: ['allIndependently', 'mostDetailedAlongRows', 'mostDetailedAlongColumns', 'individual'],
                  description:
                    'Which characteristics the condition applies to: every characteristic of the drilldown ' +
                    'independently (default), the most detailed one along the rows or the columns, or the ones ' +
                    'listed in characteristics.',
                },
                characteristics: {
                  type: 'array',
                  items: { type: 'string' },
                  description:
                    'Characteristics of the rows or columns the condition applies to (e.g. ["IOBJ_NAME"]); ' +
                    'sets the assignment to individual.',
                },
                active: { type: 'boolean', description: 'Condition active (default true).' },
                ignore_nulls: {
                  type: 'boolean',
                  description: 'Leave rows without a value out of the evaluation (default true on add_condition).',
                },
              },
              required: ['action'],
            },
          },
        },
        required: ['query_name', 'operations'],
      },
    },
    {
      name: 'bw_update_query_characteristic',
      description:
        'Set the display and access properties of the characteristics in an existing BW Query - the ' +
        'per-characteristic settings of the rows, columns, and free-characteristics areas: the query-specific ' +
        'description of the characteristic, display of result ' +
        'rows, display as key/text, access type for result values, filter value selection, refresh of ' +
        'variables, sorting, cumulation, display level, and the hierarchy assignment (fixed or from ' +
        'variables) with its display options. Pass "*" as infoobject to apply one ' +
        'set of properties to every characteristic in the layout. Every property also accepts "default", ' +
        'which drops the explicit value and falls back to the InfoObject/query default. All specs are ' +
        'applied in a single save. Characteristics must already be in the layout - add them with ' +
        'bw_update_query_layout first. All names must be technical names (e.g. "QUERY_NAME", "CHAR_NAME").',
      inputSchema: {
        type: 'object',
        properties: {
          query_name: {
            type: 'string',
            description: 'Technical name of the query to modify (e.g. "QUERY_NAME").',
          },
          transport: {
            type: 'string',
            description: 'Transport request number (e.g. DEVK900123). Only needed when the query lives on a transportable package; omit for $TMP queries.',
          },
          characteristics: {
            type: 'array',
            description: 'One entry per characteristic, or a single entry with infoobject "*" for all of them.',
            items: {
              type: 'object',
              properties: {
                infoobject: {
                  type: 'string',
                  description: 'Technical name of the characteristic (e.g. "CHAR_NAME"), or "*" for every characteristic in the layout.',
                },
                axis: {
                  type: 'string',
                  enum: ['rows', 'columns', 'free'],
                  description: 'Restrict the change to one area. Omit to hit the characteristic wherever it sits.',
                },
                description: {
                  type: 'string',
                  description: 'Query-specific description of the characteristic, shown instead of the InfoObject text in the query and in Analysis for Office (e.g. to avoid a truncated short text). "default" drops it and falls back to the InfoObject text.',
                },
                result_rows: {
                  type: 'string',
                  enum: ['always', 'suppressForOne', 'never', 'default'],
                  description: 'Display of result rows: always show, show only when there is more than one value, or never show.',
                },
                display_as: {
                  type: 'string',
                  enum: ['Key', 'Text', 'KeyAndText', 'TextAndKey', 'noDisplay', 'default'],
                  description: 'How characteristic values are rendered.',
                },
                text_type: {
                  type: 'string',
                  enum: ['standard', 'short', 'medium', 'long'],
                  description: 'Which text the value rendering uses. Only together with display_as; defaults to "standard".',
                },
                access_type: {
                  type: 'string',
                  enum: ['masterdata', 'characteristicRelations', 'dimensiondata', 'default'],
                  description: 'Access type for result values: all values of the master data table, the values the characteristic relationships allow, or posted values only.',
                },
                filter_value_selection: {
                  type: 'string',
                  enum: ['factdata', 'masterdata', 'characteristicRelations', 'dimensiondata', 'default'],
                  description: 'Where the values offered for filtering come from while the query runs: only the values in the InfoProvider, the master data table, the characteristic relationships, or only the values posted for the navigation.',
                },
                refresh_variables: {
                  type: 'string',
                  enum: ['dynamically', 'asDesigned', 'default'],
                  description: 'Whether the variables on the characteristic are refreshed dynamically or stay as designed.',
                },
                new_lines_value_help: {
                  type: 'string',
                  enum: ['masterdata', 'characteristicRelations', 'default'],
                  description: 'Input-ready queries: where the value help in new lines takes its values from.',
                },
                cumulate: {
                  type: 'string',
                  enum: ['on', 'off', 'default'],
                  description: 'Show the characteristic cumulated.',
                },
                attributes: {
                  type: 'array',
                  description:
                    'The display attributes shown next to the characteristic, in their order. Replaces the list: ' +
                    'an attribute not named is taken out, [] clears it. Not with infoobject "*".',
                  items: {
                    type: 'object',
                    properties: {
                      attribute: { type: 'string', description: 'Technical name of the attribute (e.g. "IOBJ_NAME").' },
                      display_as: {
                        type: 'string',
                        enum: ['Key', 'Text', 'KeyAndText', 'TextAndKey', 'noDisplay', 'default'],
                        description: 'How the attribute values are shown; "default" follows the InfoObject.',
                      },
                      text_type: {
                        type: 'string',
                        enum: ['standard', 'short', 'medium', 'long'],
                        description: 'Which text is shown; only together with display_as.',
                      },
                      hidden: { type: 'boolean', description: 'Keep the attribute in the query without showing it (default false).' },
                    },
                    required: ['attribute'],
                  },
                },
                display_level: {
                  type: 'string',
                  enum: ['AlsoInSimple', 'Normal', 'DetailedOnly', 'default'],
                  description: 'Level at which the characteristic is shown.',
                },
                sorting: {
                  type: 'object',
                  description: 'Sorting of the characteristic values.',
                  properties: {
                    by: {
                      type: 'string',
                      enum: ['Key', 'Text', 'default'],
                      description: 'Sort by key or by text; "default" restores sorting as selected.',
                    },
                    direction: {
                      type: 'string',
                      enum: ['Ascending', 'Descending'],
                      description: 'Sort direction (default "Ascending").',
                    },
                    sort_by_characteristic: {
                      type: 'string',
                      description: 'Characteristic or display attribute the sort runs on. Defaults to the characteristic itself.',
                    },
                  },
                  required: ['by'],
                },
                hierarchy: {
                  type: 'object',
                  description: 'Hierarchy assignment and hierarchy display options.',
                  properties: {
                    name: {
                      type: 'string',
                      description: 'Technical name of the hierarchy; "" removes the assignment. Also switches the hierarchy on or off unless active is given explicitly.',
                    },
                    name_variable: {
                      type: 'string',
                      description: 'Hierarchy variable on the characteristic that supplies the hierarchy instead of a fixed name (e.g. "VAR_NAME"). Not with infoobject "*".',
                    },
                    active: { type: 'boolean', description: 'Whether the assigned hierarchy is active.' },
                    version: { type: 'string', description: 'Hierarchy version; only where the hierarchies of the characteristic are version-dependent.' },
                    version_variable: {
                      type: 'string',
                      description: 'Variable on 0HIER_VERS that supplies the version instead of a fixed one (e.g. "VAR_NAME").',
                    },
                    valid_to: {
                      type: 'string',
                      description: 'Key date of the hierarchy (YYYYMMDD); "" follows the key date of the query. Only where the hierarchies of the characteristic are time-dependent.',
                    },
                    valid_to_variable: {
                      type: 'string',
                      description: 'Variable on 0CALDAY or 0DATE that supplies the key date of the hierarchy (e.g. "VAR_NAME").',
                    },
                    expand_to_level: {
                      type: 'integer',
                      minimum: 0,
                      description: 'Expand the hierarchy to this level; 0 restores the default.',
                    },
                    child_node_position: {
                      type: 'string',
                      enum: ['above', 'below', 'default'],
                      description: 'Position of child nodes relative to their parent.',
                    },
                    postable_node_values: {
                      type: 'string',
                      enum: ['show', 'hide', 'default'],
                      description: 'Show the values posted on nodes.',
                    },
                    suppress_single_child_nodes: {
                      type: 'string',
                      enum: ['on', 'off', 'default'],
                      description: 'Suppress nodes that have only one child.',
                    },
                    sorting: {
                      type: 'object',
                      description: 'Sorting within the hierarchy; "default" sorts as in the hierarchy.',
                      properties: {
                        by: { type: 'string', enum: ['Key', 'Text', 'default'] },
                        direction: { type: 'string', enum: ['Ascending', 'Descending'] },
                      },
                      required: ['by'],
                    },
                  },
                },
              },
              required: ['infoobject'],
            },
          },
        },
        required: ['query_name', 'characteristics'],
      },
    },
    {
      name: 'bw_get_composite_provider',
      description:
        'Read a CompositeProvider (HCPR) structure — general info, view node type (Union/Join), ' +
        'source providers (inputs) with mapping counts, fields with their field group (dimension) and, for InfoObject-bound fields, ' +
        'their name usage ("direct" or "unique_name" — a query finds a "unique_name" field only under "<prefix>-<FIELD>") ' +
        'and the navigation attributes switched on ("<FIELD_IOBJ>__<ATTR_NAME>"), ' +
        'the declared field groups, the SQL filter of the view node (filter_expression), join condition, and temporal join details. Returns the inactive version.',
      inputSchema: {
        type: 'object',
        properties: {
          composite_provider_name: {
            type: 'string',
            description: 'Technical name of the CompositeProvider (e.g. "HCPR_NAME").',
          },
          node: {
            type: 'string',
            description: 'View node to show the fields and inputs of (e.g. "J1"); defaults to the default node. view_nodes lists all nodes when there is more than one.',
          },
        },
        required: ['composite_provider_name'],
      },
    },
    {
      name: 'bw_update_composite_provider',
      description:
        'Change a CompositeProvider (HCPR): its fields, its source providers, their field mappings, the join condition, or root settings. ' +
        'Every action returns a lock_handle that must be passed to bw_activate (object type hcpr) — an HCPR cannot be activated without it. ' +
        'Fields: "add_field" (default) adds an element plus a mapping in every part provider supplying it, taking the field metadata from there; "remove_field" removes the element and all mappings referencing it, and refuses a field that is the common target of a join condition or the compounding parent of another field. A compounded field brings its compounding parent along wherever it is added or mapped. ' +
        'Sources: "add_input" attaches a source provider, creates the target elements it needs and returns the generated alias; "remove_input" strips one by alias and leaves its fields in place, so a replacement input can feed them (auto-mapping reuses fields no input feeds). On a join node the condition has to be set again afterwards. "replace_input" puts another provider (provider_name) in the place of one input: mappings stay where the new provider has a field of the same name, joins follow, and the answer carries the new alias and the mappings it dropped. ' +
        'Mappings: "update_mapping" replaces the complete mapping list of one input; pass no mappings to map every field of its source one to one. This is also how an input attached at creation time gets its mappings. The result names fields that no input feeds any more. ' +
        'Joins: "update_join" sets the condition between one pair of inputs — call it once per pair to build an N-way join — and "remove_join" drops one pair. Both sides of a join key need a common target field: update_join maps the right key onto the field the left key feeds (creating it if needed) and reports it; a key that leaves the condition goes back to being fed by the left input only, since in a join only a key field may be fed by both sides. ' +
        'Field groups and name usage: every field the tool creates goes into a field group (CHARACTERISTICS or KEYFIGURES unless dimension names another) and, when it is named after its InfoObject, uses that InfoObject directly by name — the form a query needs to find it. "update_fields" moves existing fields into a group and/or switches their name usage; "update_group" creates a group, changes its label or renames it. ' +
        'Navigation attributes: "update_navigation_attributes" switches navigation attributes of one InfoObject-bound field on or off. In a union every part provider that supplies the field must deliver the attribute too: an aDSO does, an aggregation level or another CompositeProvider only when it lists the attribute as a field; the result warns about parts that cannot. ' +
        'Filter: "update_filter" sets or removes the SQL filter of the view node (filter_expression). Join keys take an operator other than equality in key_pairs (operator); such a pair gets a target field per side in place of a common one. ' +
        'View nodes: a CompositeProvider is a tree of nodes, each with its own fields and inputs; an input is a provider or the node below. "insert_node" puts a join, union, projection or aggregation node (node_type) above one input (input_alias) or, without it, above the default node; a join node takes its second input with provider_name. "remove_node" takes a node out with the nodes below it. Every other action works on the node named in node, the default node if omitted; an input that is a node has the node name as its alias. ' +
        'Temporal join: "update_temporal_join" makes a join temporal — the inputs are joined for the time their records are valid. A characteristic input with time-dependent attributes brings its validity along (time_dependent_fields: false reads its attributes as of a key date instead); an aDSO input takes part with a validity interval in two of its date fields (valid_from_field, valid_to_field) or names the date the other inputs are read for (key_date_field). temporal_join: false switches it off. ' +
        'SAP HANA views: an input can be a calculation, analytic or attribute view of the SAP HANA repository, named "<package>::<view>" in provider_name. Its fields become plain fields of the CompositeProvider with the matching ABAP data type; mandatory input parameters of the view are mapped like fields and become parameters of the CompositeProvider. A view BW generated itself is not accepted. ' +
        'Settings: "update_settings" edits label, stackable, default node and aggregation behaviour.',
      inputSchema: {
        type: 'object',
        properties: {
          composite_provider_name: {
            type: 'string',
            description: 'Technical name of the CompositeProvider (e.g. "HCPR_NAME").',
          },
          action: {
            type: 'string',
            enum: [
              'add_field', 'remove_field', 'add_input', 'remove_input', 'replace_input', 'insert_node', 'remove_node',
              'update_mapping', 'update_join', 'remove_join', 'update_fields', 'update_group', 'update_filter',
              'update_temporal_join', 'update_navigation_attributes', 'update_settings',
            ],
            description: 'Defaults to "add_field".',
          },
          info_object_name: {
            type: 'string',
            description:
              'add_field / remove_field / update_fields: field name or comma-separated list (e.g. "IOBJ_NAME" or "IOBJ_A,IOBJ_B"). ' +
              'update_navigation_attributes: the one field whose navigation attributes change.',
          },
          navigation_attributes: {
            type: 'array',
            items: { type: 'string' },
            description:
              'update_navigation_attributes: attributes to switch, by attribute name ("ATTR_NAME") or as "<FIELD_IOBJ>__<ATTR_NAME>". ' +
              'Only navigation attributes of the InfoObject behind the field qualify; an unknown name is refused with the offered ones listed.',
          },
          enabled: {
            type: 'boolean',
            description: 'update_navigation_attributes: true (default) switches the attributes on, false switches them off.',
          },
          field_description: {
            type: 'string',
            description: 'update_fields: the description of the listed fields in this CompositeProvider.',
          },
          node: {
            type: 'string',
            description: 'Name of the view node the action works on (e.g. "J1"), for a CompositeProvider with more than one; defaults to the default node. remove_node: the node to remove.',
          },
          node_type: {
            type: 'string',
            enum: ['join', 'union', 'projection', 'aggregation'],
            description: 'insert_node: kind of the new view node.',
          },
          filter_expression: {
            type: 'string',
            description: 'update_filter: the SQL condition every record of the view node has to meet, written over the fields of the CompositeProvider in double quotes (e.g. "FIELD_NAME" = \'VALUE\'); an empty text removes the filter.',
          },
          temporal_join: {
            type: 'boolean',
            description: 'update_temporal_join: true (default) writes the temporal join, false switches it off.',
          },
          time_dependent_fields: {
            type: 'boolean',
            description: 'update_temporal_join, with input_alias of a characteristic that has time-dependent attributes: true (default) joins over its validity, false reads its attributes as of a key date.',
          },
          valid_from_field: {
            type: 'string',
            description: 'update_temporal_join, with input_alias of an aDSO: the date field a record is valid from (e.g. "FIELD_NAME"). Goes with valid_to_field; both empty remove the interval.',
          },
          valid_to_field: {
            type: 'string',
            description: 'update_temporal_join, with input_alias of an aDSO: the date field a record is valid to.',
          },
          key_date_field: {
            type: 'string',
            description: 'update_temporal_join, with input_alias: the date field of that input the time-dependent inputs are read for; an empty text removes it.',
          },
          new_field_name: {
            type: 'string',
            description: 'update_fields: a new name for the one field named in info_object_name. Its mappings and the references of other fields follow. A field exposed under its InfoObject name keeps that name until name_usage is "unique_name"; the same call can set it.',
          },
          name_usage: {
            type: 'string',
            enum: ['direct', 'unique_name'],
            description:
              'How an InfoObject-bound field is exposed. "direct" uses the InfoObject directly by name, so a query finds the field under the InfoObject name; ' +
              '"unique_name" exposes it as "<prefix>-<FIELD>" instead. ' +
              'add_field / add_input / update_mapping: applies to the fields the call creates; defaults to "direct" for a field named after its InfoObject, "unique_name" otherwise. ' +
              'update_fields: switches the listed existing fields.',
          },
          dimension: {
            type: 'string',
            description:
              'Field group name (e.g. "GROUP_NAME"). add_field / add_input / update_mapping: group for the fields the call creates, defaults to CHARACTERISTICS or KEYFIGURES. ' +
              'update_fields: group to move the listed fields into. A group other than the two defaults must be declared first with "update_group". ' +
              'update_group: the group to create, relabel or rename.',
          },
          new_dimension_name: {
            type: 'string',
            description: 'update_group: rename the group to this name; its fields move along.',
          },
          source_providers: {
            type: 'string',
            description:
              'add_field only. Comma-separated part provider names or aliases (e.g. "PROVIDER_NAME", "<package>::<view>" for a SAP HANA view, or "U1.ADSO.1") to restrict which inputs get a mapping. ' +
              'Omit to map the field in every part provider that contains it.',
          },
          provider_name: {
            type: 'string',
            description: 'add_input / replace_input: technical name of the source InfoProvider to attach, or a SAP HANA view as "<package>::<view>".',
          },
          provider_type: {
            type: 'string',
            description: 'add_input / replace_input: TLOGO-style suffix used in the generated alias (e.g. "ADSO"). Defaults to "ADSO".',
          },
          input_alias: {
            type: 'string',
            description: 'remove_input / replace_input / update_mapping: alias of the input (e.g. "U1.ADSO.1").',
          },
          mappings: {
            type: 'array',
            description:
              'add_input / update_mapping. Omit or pass an empty list to map every field of the source one to one.',
            items: {
              type: 'object',
              properties: {
                target: { type: 'string', description: 'Element name in the CompositeProvider.' },
                source: { type: 'string', description: 'Field name on the source; defaults to target.' },
                constant_value: { type: 'string', description: 'Constant instead of a source field.' },
                info_object_name: { type: 'string', description: 'Bind a newly created target element to this InfoObject.' },
                name_usage: {
                  type: 'string',
                  enum: ['direct', 'unique_name'],
                  description: 'Name usage of a newly created target element; overrides the top-level name_usage.',
                },
                dimension: { type: 'string', description: 'Field group of a newly created target element; overrides the top-level dimension.' },
              },
              required: ['target'],
            },
          },
          left_alias: {
            type: 'string',
            description: 'update_join / remove_join: alias of the left input.',
          },
          right_alias: {
            type: 'string',
            description: 'update_join / remove_join: alias of the right input.',
          },
          key_pairs: {
            type: 'array',
            description: 'update_join: the join key field pairs, named as they appear on each side\'s own source.',
            items: {
              type: 'object',
              properties: {
                left: { type: 'string' },
                right: { type: 'string' },
                operator: { type: 'string', enum: ['EQ', 'NE', 'LT', 'LE', 'GT', 'GE'], description: 'How the two keys are compared (default EQ). A pair that is not compared for equality gets no common target field.' },
              },
              required: ['left', 'right'],
            },
          },
          join_type: {
            type: 'string',
            description: 'update_join: "inner" (default), "leftOuter", etc. — lowercase first letter.',
          },
          cardinality: {
            type: 'string',
            description: 'update_join: defaults to "CN_N".',
          },
          label: {
            type: 'string',
            description: 'update_settings: new description. update_group: label of the field group.',
          },
          stackable: {
            type: 'boolean',
            description: 'update_settings.',
          },
          default_node: {
            type: 'string',
            description: 'update_settings: path reference to the default view node (e.g. "#///U1").',
          },
          aggregation_behaviour: {
            type: 'string',
            description: 'update_settings.',
          },
          transport: {
            type: 'string',
            description: 'Optional transport request (e.g. DEVK900123). Omit for local objects.',
          },
        },
        required: ['composite_provider_name'],
      },
    },
    {
      name: 'bw_create_composite_provider',
      description:
        'Create a CompositeProvider (HCPR). Without copy_from it creates a view node of the given type with the listed source providers attached — entity only, so give them their mappings afterwards with bw_update_composite_provider action "update_mapping". ' +
        'A Union node may be created empty; a JOIN node must be created WITH its sources, since a join node without inputs makes the server dump. ' +
        'With copy_from the server copies view node, inputs and mappings from an existing CompositeProvider. ' +
        'The result is inactive — activate it with bw_activate (object type hcpr).',
      inputSchema: {
        type: 'object',
        properties: {
          composite_provider_name: {
            type: 'string',
            description: 'Name for the new CompositeProvider (e.g. "HCPR_NAME").',
          },
          label: { type: 'string', description: 'Description.' },
          info_area: { type: 'string', description: 'InfoArea to create it in (e.g. "AREA_NAME").' },
          view_type: {
            type: 'string',
            enum: ['Join', 'Union'],
            description: 'View node type. Defaults to "Join".',
          },
          inputs: {
            type: 'array',
            description: 'Source InfoProviders to attach right away. Required in practice for a Join node.',
            items: {
              type: 'object',
              properties: {
                provider_name: { type: 'string' },
                provider_type: { type: 'string', description: 'TLOGO-style suffix, e.g. "ADSO". Defaults to "ADSO".' },
              },
              required: ['provider_name'],
            },
          },
          copy_from: {
            type: 'string',
            description:
              'Copy the structure of this existing CompositeProvider. view_type, inputs and stackable are then irrelevant — they come from the template.',
          },
          stackable: { type: 'boolean', description: 'Defaults to false.' },
          package: { type: 'string', description: 'Development package (default "$TMP").' },
        },
        required: ['composite_provider_name', 'label', 'info_area'],
      },
    },
    {
      name: 'bw_list_contents',
      description:
        'Read the direct children of any node in the BW repository tree. ' +
        'The path parameter maps to the navigation hierarchy: ' +
        'use "/" or "" for all InfoAreas, ' +
        '"area/{name}" for InfoArea contents (object type folders), ' +
        '"area/{name}/{folder}" for objects within a folder (e.g. "area/MYAREA/adso"), ' +
        '"{type}/{name}" to expand an object (e.g. "hcpr/CP_NAME" → sub-folders), ' +
        '"{type}/{name}/{subfolder}" for objects within a sub-folder (e.g. "adso/ADSO_NAME/trfn"). ' +
        'Returns name, description, object_type, object_subtype, status, has_children, ' +
        'self_url, fiori_only, and children_path (pass directly to bw_list_contents to drill down).',
      inputSchema: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description:
              'Repository path to list. Use "/" or "" for all InfoAreas. ' +
              'Examples: "area/MYAREA", "area/MYAREA/hcpr", "hcpr/CP_NAME", "hcpr/CP_NAME/elem_ckf", "adso/ADSO_NAME/trfn".',
          },
        },
        required: ['path'],
      },
    },
    {
      name: 'bw_read_metadata_tables',
      description:
        'Read a BW object definition from its metadata tables (ADT DataPreview, read-only; needs ADT ' +
        'authorization). The route for objects without a REST resource on this system. object_type → result: ' +
        'TRFN transformation with rules and routine code; ' +
        'DTPA DTP; ' +
        'ODSO classic DSO, CUBE InfoCube, MPRO MultiProvider (parts with their type) — each with load history; ' +
        'ADSO load history only; ' +
        'ANPR analysis process (nodes, field rules, routine code; "Z*" lists them); ' +
        'ISIP InfoPackage (a DataSource name lists its InfoPackages); ' +
        'RSPC process chain definition; RSPCLOG chain runs; ' +
        'PLSE planning function; PLSQ planning sequence; PLCR planning properties; PLDS data slices. ' +
        'Details per type are in the object_type parameter. Prefer the REST tool (bw_get_transformation, ' +
        'bw_get_dtp, …) where the system publishes one.',
      inputSchema: {
        type: 'object',
        properties: {
          object_type: {
            type: 'string',
            description:
              'Object type to read. ' +
              'TRFN: rules incl. start/end/expert and field routine source code. ' +
              'DTPA: settings; the filter definition (selections, filter routine, semantic group, package ' +
              'sizes) is a serialised ABAP object, reported only where the optional helper endpoint of ' +
              'bw75/README.md is installed and named as unreadable where it is not. ' +
              'ADSO: load history only — structure and settings come from bw_get_adso. ' +
              'ODSO, CUBE, MPRO: structure, and for MPRO the part providers with their type, so each can ' +
              'be passed on directly; a name read under the wrong provider type names the right one. ' +
              'ADSO, ODSO, CUBE and MPRO end with the load history (request, status, update mode, start, ' +
              'user, duration, records, source) — on a classic release the only route to load status. ' +
              'RSPC: steps with variant parameters in execution order; parallel branches have no order ' +
              'among themselves, so read the "After" line of each step. ' +
              'RSPCLOG: process chain runs — a chain name gives the run history plus the steps of the ' +
              'newest run, a 25-character log id the steps of that run, a pattern with * the last status ' +
              'of every matching chain; a red run lists its red load requests, an InfoPackage request with its error messages and the file it read. ' +
              'PLSE: planning function type, aggregation level, characteristic usage, conditions, ' +
              'parameters, FOX formula as source code. PLSQ: planning sequence steps in execution order. ' +
              'PLCR: planning properties and characteristic relationships. PLDS: data slices (no REST ' +
              'resource on any release). PLCR and PLDS are keyed by the InfoProvider, not the aggregation level. ' +
              'ANPR: analysis process (APD, classic only) — nodes in execution order with the object each ' +
              'source reads and each target writes, the edges with their field rules (copies and ' +
              'constants), filters, formulas and routine code; a pattern with * lists the analysis ' +
              'processes, which bw_search cannot find. ' +
              'ISIP: InfoPackage (classic only) — DataSource, file settings, selections with routines, ' +
              'deletion settings, the process chains using it, load history with the error messages and the file of each red request.',
          },
          object_name: {
            type: 'string',
            description:
              'Technical name of the object (for TRFN the UUID-like transformation ID; for PLCR and PLDS the ' +
              'InfoProvider, not the aggregation level; for RSPCLOG a chain name, a run log id, or a ' +
              'pattern such as "Z*" for the last status per chain; for ANPR a process name or a pattern ' +
              'such as "Z*"; for ISIP the InfoPackage id, or a DataSource name to list its InfoPackages).',
          },
        },
        required: ['object_type', 'object_name'],
      },
    },
    {
      name: 'bw_system_profile',
      description:
        'Find out what the connected BW system is and which of this server\'s tools will work on it. ' +
        'Distinguishes SAP BW/4HANA from classic SAP BW (7.5) via the system\'s own b4hanamode flag, ' +
        'lists which REST endpoint groups the system publishes, and verifies three preconditions: ' +
        'Accept-header handling (a broken one makes almost every call fail with HTTP 406 on BW 7.5), ' +
        'access to the ADT DataPreview service, and whether the reporting resource of the modeling ' +
        'API is implemented — the REST route to query data, which a classic release publishes ' +
        'without implementing; BICS itself is present there, and InA clients reach it by their ' +
        'own route. ' +
        'Call it before planning work on a system whose release you do not already know: the answer says which tool ' +
        'groups are available and which route to take where they are not — on classic BW, for instance, ' +
        'transformations, DTPs and the classic providers have no REST resource and are read with ' +
        'bw_read_metadata_tables instead. One call beats inferring the release from failed ones.',
      inputSchema: {
        type: 'object',
        properties: {},
        required: [],
      },
    },
    {
      name: 'bw_list_source_systems',
      description:
        'List logical source systems (LSYS) registered in the BW datasource structure. ' +
        'If source_system_type is provided, lists only source systems of that type (e.g. "ODP_SAP", "ODP_BW", "FILE"). ' +
        'If omitted, lists all source systems across all types. ' +
        'Returns each LSYS with name, description, source_system_type, status, self_url, and children_path ' +
        '(pass children_path directly to bw_list_datasources as the source_system argument).',
      inputSchema: {
        type: 'object',
        properties: {
          source_system_type: {
            type: 'string',
            description:
              'Optional source system type filter. Known values: ODP_BW, ODP_SAP, ODP_CDS, ODP, FILE. ' +
              'Omit to list all source systems.',
          },
        },
        required: [],
      },
    },
    {
      name: 'bw_list_datasources',
      description:
        'List all DataSources (RSDS) available under a logical source system. ' +
        'Recursively traverses the full application component (APCO) hierarchy — may take time for large systems. ' +
        'Returns each DataSource with name, source_system, description, status, self_url, and apco_path ' +
        '(ordered list of application component titles from root to the DataSource). ' +
        'Optional apco_path_filter restricts the result to a hierarchy subtree and also prunes traversal.',
      inputSchema: {
        type: 'object',
        properties: {
          source_system: {
            type: 'string',
            description: 'Logical source system name (e.g. "LSYS_NAME"). Case-insensitive.',
          },
          format: {
            type: 'string',
            enum: ['text', 'raw'],
            description: 'Output format. "text" (default): compact plain-text table. "raw": raw XML feed bodies from BW.',
          },
          apco_path_filter: {
            type: 'string',
            description:
              'Optional APCO hierarchy filter. A contiguous sequence of APCO names, "/"-style separated by ">". ' +
              'May start at any depth in the hierarchy (not root-anchored). Example: "LEVEL_1 > LEVEL_2" returns ' +
              'every DataSource that lives under a path containing LEVEL_1 directly followed by LEVEL_2. ' +
              'Each segment matches case-insensitively against the APCO display title OR the technical APCO name (trimmed). ' +
              'A single segment like "IS-U" returns all DataSources under any APCO subtree named "IS-U", at any depth.',
          },
        },
        required: ['source_system'],
      },
    },
    {
      name: 'bw_get_source_system',
      description:
        'Read the metadata of a single logical source system (LSYS) — type, description, connection details, and maintenance properties.',
      inputSchema: {
        type: 'object',
        properties: {
          source_system: {
            type: 'string',
            description: 'Logical source system name (e.g. "LSYS_NAME"). Case-insensitive.',
          },
        },
        required: ['source_system'],
      },
    },
    {
      name: 'bw_get_datasource',
      description:
        'Read the full structure of a DataSource (RSDS) — metadata, all fields with types and properties, and adapter configuration.',
      inputSchema: {
        type: 'object',
        properties: {
          datasource_name: {
            type: 'string',
            description: 'Technical name of the DataSource (e.g. "DS_NAME").',
          },
          source_system: {
            type: 'string',
            description: 'Logical source system name (e.g. "LSYS_NAME").',
          },
          format: {
            type: 'string',
            enum: ['text', 'raw'],
            description: 'Output format. "text" (default): compact human-readable summary. "raw": raw XML from BW.',
          },
        },
        required: ['datasource_name', 'source_system'],
      },
    },
    {
      name: 'bw_change_datasource_delta',
      description:
        'Change the delta process of a DataSource (RSDS deltaProperties). Full read-modify-write; ' +
        'the requested value is validated against the DataSource\'s admissible delta values. ' +
        'Leaves the DataSource inactive — activate separately with bw_activate (object_type "rsds"). ' +
        'Pass delta_process as an empty string to remove the delta process.',
      inputSchema: {
        type: 'object',
        properties: {
          datasource_name: {
            type: 'string',
            description: 'Technical name of the DataSource (e.g. "DATASOURCE_NAME").',
          },
          source_system: {
            type: 'string',
            description: 'Source system of the DataSource (compound key), e.g. "SOURCE_SYSTEM".',
          },
          delta_process: {
            type: 'string',
            description: 'Target delta process code (e.g. "FIL0"), or empty string for no delta.',
          },
        },
        required: ['datasource_name', 'source_system', 'delta_process'],
      },
    },
    {
      name: 'bw_set_datasource_fields',
      description:
        'Set the transfer flag of one or more DataSource fields (fieldProperties@transfer) ' +
        'and/or the segment language field designation. ' +
        'Full read-modify-write; only the field transfer flags and/or the segment languageField change. ' +
        'Fields marked transferNotAllowed are skipped when enabling transfer. ' +
        'At least one of fields / language_field must be given. ' +
        'Leaves the DataSource inactive — activate separately with bw_activate (object_type "rsds"). ' +
        'Pass transport for a transportable DataSource so the change is recorded on that request.',
      inputSchema: {
        type: 'object',
        properties: {
          datasource_name: {
            type: 'string',
            description: 'Technical name of the DataSource (e.g. "DATASOURCE_NAME").',
          },
          source_system: {
            type: 'string',
            description: 'Source system of the DataSource (compound key), e.g. "SOURCE_SYSTEM".',
          },
          fields: {
            type: 'array',
            description: 'Fields to change and their target transfer flag.',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', description: 'Field name (e.g. "FIELD_NAME").' },
                transfer: { type: 'boolean', description: 'true to transfer the field, false to exclude it.' },
              },
              required: ['name', 'transfer'],
            },
          },
          language_field: {
            type: 'string',
            description:
              'Set to a field name (e.g. "FIELD_NAME") to designate the segment language field, ' +
              'set to "" to clear the designation. Clearing it fixes ODP text loads that abort with ' +
              '"Filter condition cannot be interpreted by DataSource" (RODPS_SAPI004). ' +
              'After the change, activate the DataSource with bw_activate (object_type "rsds").',
          },
          transport: {
            type: 'string',
            description: 'Transport request (e.g. DEVK900123). Required for a transportable DataSource; omit for local ($TMP).',
          },
        },
        required: ['datasource_name', 'source_system'],
      },
    },
    {
      name: 'bw_preview_datasource',
      description:
        'Fetch a live data preview / sample rows from a DataSource (RSDS) — ' +
        'reads the first N rows directly from the source system and returns them ' +
        'as a formatted table with field names as column headers. ' +
        'Use this when the user wants to see, sample, preview, or inspect the actual ' +
        'data behind a DataSource (e.g. "show me data from DS_X", "preview 50 rows", ' +
        '"what does DS_X look like"). ' +
        'For data from an aDSO, CompositeProvider, or BEx query, use bw_query_data instead.',
      inputSchema: {
        type: 'object',
        properties: {
          datasource_name: {
            type: 'string',
            description: 'DataSource name (e.g. "DS_NAME"). Case-insensitive.',
          },
          source_system: {
            type: 'string',
            description: 'Logical source system name (e.g. "LSYS_NAME"). Case-insensitive.',
          },
          records: {
            type: 'number',
            description: 'Number of records to fetch (default: 20). SAP returns at most this many rows.',
          },
        },
        required: ['datasource_name', 'source_system'],
      },
    },
    {
      name: 'bw_list_remote_entities',
      description:
        'List what a source system offers as a DataSource basis — read-only discovery (the value help ' +
        'the DataSource wizard shows). On a HANA source system (local schema, SDA, SDI): the remote ' +
        'entities (HANA views / virtual tables); each technical_name binds into bw_create_datasource as ' +
        'hana_entity. On an ODP source system: the ODPs of its context (e.g. "NAME$F" facts, "NAME$P" ' +
        'attributes, "NAME$T" texts, "NAME$H" hierarchies), with semantics and description; each odp_name ' +
        'binds into bw_create_datasource as odp_name. Other source system types are refused.',
      inputSchema: {
        type: 'object',
        properties: {
          source_system: {
            type: 'string',
            description: 'Logical source system name (e.g. "LSYS_NAME"). A HANA (local, SDA, SDI) or ODP source system.',
          },
          search_pattern: {
            type: 'string',
            description: 'Wildcard pattern on the entity or ODP name (default "*" for all), e.g. "NAME*".',
          },
          result_size: {
            type: 'number',
            description: 'Maximum number of rows to return (default 200). Check result_complete to see if truncated.',
          },
        },
        required: ['source_system'],
      },
    },
    {
      name: 'bw_replicate_datasource',
      description:
        'Replicate an existing DataSource from its source object (the ODP or the HANA remote entity), as ' +
        '"Update DataSource" / "Replicate Metadata" does in the modeling tools: fields the source added are ' +
        'taken over (transferred), fields it dropped are removed, and changed types, keys and the delta ' +
        'process follow the source. Fields that existed keep their transfer flag. The result lists the added, ' +
        'removed and changed fields. With check_only nothing is changed — use it to find a DataSource that ' +
        'lags behind its source. The DataSource is activated afterwards unless activate is false. ' +
        'Transformations reading the DataSource need a rule for every new field afterwards ' +
        '(bw_update_transformation).',
      inputSchema: {
        type: 'object',
        properties: {
          datasource_name: {
            type: 'string',
            description: 'Technical name of the DataSource (e.g. "DS_NAME").',
          },
          source_system: {
            type: 'string',
            description: 'Logical source system of the DataSource (e.g. "LSYS_NAME").',
          },
          check_only: {
            type: 'boolean',
            description: 'Only compare with the source and report the differences; change nothing (default false).',
          },
          activate: {
            type: 'boolean',
            description: 'Activate the DataSource after taking the changes over (default true).',
          },
          transport: {
            type: 'string',
            description: 'Transport request for a DataSource that is not a local object.',
          },
        },
        required: ['datasource_name', 'source_system'],
      },
    },
    {
      name: 'bw_create_datasource',
      description:
        'Create a DataSource (RSDS) from the server\'s field proposal, leaving it inactive. The server ' +
        'derives the complete field/segment structure from the source object. Two source system kinds: ' +
        'a HANA source system (local schema, SDA, SDI) with a remote entity as hana_entity, or an ODP ' +
        'source system (any context, e.g. BW, SAPI, ABAP_CDS) with an ODP as odp_name — the DataSource ' +
        'type follows the ODP semantics (facts → transaction data, attributes → master data, texts, ' +
        'hierarchies). The source object is looked up first: a missing ODP or an unsupported source ' +
        'system type is refused before anything is created. ' +
        'Local objects only (Development-Class $TMP); no transport handling. ' +
        'The source object binds via the adapter externalObject attribute, not by name equality — ' +
        'use bw_list_remote_entities to find it. ' +
        'After creation, activate separately with bw_activate (object_type "rsds", the same ' +
        'source_system, lock_handle "").',
      inputSchema: {
        type: 'object',
        properties: {
          datasource_name: {
            type: 'string',
            description: 'Technical name for the new DataSource (e.g. "DS_NAME").',
          },
          source_system: {
            type: 'string',
            description: 'Logical source system name (e.g. "LSYS_NAME"). A HANA (local, SDA, SDI) or ODP source system.',
          },
          application_component: {
            type: 'string',
            description: 'Application component (APCO) to file the DataSource under (e.g. "APCO_NAME").',
          },
          hana_entity: {
            type: 'string',
            description: 'Remote entity technical name (technicalName from bw_list_remote_entities), bound as the ' +
              'adapter externalObject. Defaults to datasource_name as a convenience; set independently when they differ. ' +
              'Case-sensitive — passed to the source as-is. HANA source systems only.',
          },
          odp_name: {
            type: 'string',
            description: 'ODP to base the DataSource on (odp_name from bw_list_remote_entities), with its ' +
              'semantics suffix, e.g. "OBJECT_NAME$F". A name without suffix is accepted when exactly one ' +
              'ODP carries it. Defaults to datasource_name. ODP source systems only.',
          },
          description: {
            type: 'string',
            description: 'DataSource description (default: the ODP description, or the hana_entity value).',
          },
        },
        required: ['datasource_name', 'source_system', 'application_component'],
      },
    },
    {
      name: 'bw_get_ckf',
      description:
        'Read a global Calculated Key Figure (CKF) defined at CompositeProvider level. ' +
        'Returns technical name, description, the formula both as a rendered string and as a ' +
        'structured tree (formula_tree) that bw_create_ckf and bw_update_ckf take back unchanged, the ' +
        'exception aggregation of the CKF (null for standard aggregation; same shape the write tools take), ' +
        'metadata, and the full dependency graph of referenced CKF/RKF sub-components.',
      inputSchema: {
        type: 'object',
        properties: {
          component_name: {
            type: 'string',
            description: 'Technical name of the CKF (e.g. "CKF_NAME").',
          },
        },
        required: ['component_name'],
      },
    },
    {
      name: 'bw_get_rkf',
      description:
        'Read a global Restricted Key Figure (RKF) defined at CompositeProvider level. ' +
        'Returns technical name, description, base measure, characteristic filters, metadata, ' +
        'and the full dependency graph of referenced CKF/RKF sub-components.',
      inputSchema: {
        type: 'object',
        properties: {
          component_name: {
            type: 'string',
            description: 'Technical name of the RKF (e.g. "RKF_NAME").',
          },
        },
        required: ['component_name'],
      },
    },
    {
      name: 'bw_get_key_figure_folders',
      description:
        'Read the folders the reusable key figures of an InfoProvider are filed under: for restricted and for ' +
        'calculated key figures each, the folders with their nesting and the key figures in every folder and ' +
        'outside of any.',
      inputSchema: {
        type: 'object',
        properties: {
          provider_name: { type: 'string', description: 'Technical name of the InfoProvider (e.g. "PROVIDER_NAME").' },
        },
        required: ['provider_name'],
      },
    },
    {
      name: 'bw_update_key_figure_folders',
      description:
        'Create, rename, move or delete the folders the reusable key figures of an InfoProvider are filed under. ' +
        'Restricted and calculated key figures have separate folders, and a folder name is unique across both. ' +
        'Deleting a folder moves its key figures and subfolders one level up; renaming keeps them in it. ' +
        'To file a key figure under a folder, pass folder to bw_update_rkf / bw_update_ckf.',
      inputSchema: {
        type: 'object',
        properties: {
          provider_name: { type: 'string', description: 'Technical name of the InfoProvider (e.g. "PROVIDER_NAME").' },
          operations: {
            type: 'array',
            minItems: 1,
            description: 'Applied in order and stored together.',
            items: {
              type: 'object',
              properties: {
                action: { type: 'string', enum: ['create', 'update', 'delete'] },
                name: {
                  type: 'string',
                  description: 'Folder name (e.g. "FOLDER_NAME"): at most 30 characters, stored in upper case.',
                },
                kind: {
                  type: 'string',
                  enum: ['rkf', 'ckf'],
                  description: 'create: whether the folder holds restricted or calculated key figures. Taken from parent when one is given.',
                },
                description: { type: 'string', description: 'create, update: text shown for the folder.' },
                parent: {
                  type: 'string',
                  description: 'create, update: folder the folder sits in; an empty string is the top level.',
                },
                new_name: { type: 'string', description: 'update: new name of the folder.' },
              },
              required: ['action', 'name'],
            },
          },
        },
        required: ['provider_name', 'operations'],
      },
    },
    {
      name: 'bw_get_structure',
      description:
        'Read a global Structure defined at CompositeProvider level. ' +
        'Returns the ordered member list with type (Selection/Formula), referenced component ' +
        'or IOBJ name, characteristic filters, and the full dependency graph.',
      inputSchema: {
        type: 'object',
        properties: {
          component_name: {
            type: 'string',
            description: 'Technical name of the Structure (e.g. "STR_NAME").',
          },
        },
        required: ['component_name'],
      },
    },
    {
      name: 'bw_create_rkf',
      description:
        'Create one reusable Restricted Key Figure (RKF, TLOGO ELEM) on an InfoProvider. ' +
        'Built for mass creation: one RKF per call — the agent loops. The RKF restricts a basic key ' +
        'figure (base_key_figure) or another reusable RKF or CKF (base_component) by characteristic ' +
        'restrictions with fixed values or variables, optionally as a constant selection. Everything is ' +
        'checked before the RKF is created. ' +
        'The RKF is written consistent (no separate activation step). ' +
        'All names must be technical names (e.g. "PROVIDER_NAME", "RKF_NAME", "KYF_NAME", "IOBJ_NAME").',
      inputSchema: {
        type: 'object',
        properties: {
          provider_name: {
            type: 'string',
            description: 'Technical name of the InfoProvider the RKF is built on (e.g. "PROVIDER_NAME").',
          },
          technical_name: {
            type: 'string',
            description:
              'Technical name of the RKF to create (e.g. "RKF_NAME"). Convention is typically ' +
              'PROVIDER_SUFFIX, but the name is free.',
          },
          description: {
            type: 'string',
            description: 'RKF description text.',
          },
          base_key_figure: {
            type: 'string',
            description: 'Technical name of the basic key figure to restrict (e.g. "KYF_NAME"). One of base_key_figure and base_component is required.',
          },
          base_component: {
            type: 'string',
            description: 'Technical name of the reusable RKF or CKF to restrict (e.g. "CKF_NAME"), in place of base_key_figure.',
          },
          restrictions: {
            type: 'array',
            description: 'Characteristic restrictions applied to the base, one entry per characteristic.',
            items: RKF_RESTRICTION_ITEM,
          },
          properties: MEASURE_PROPERTIES,
          folder: { type: 'string', description: MEASURE_FOLDER_DESCRIPTION },
          info_area: {
            type: 'string',
            description: 'Optional InfoArea (technical name). When omitted, no InfoArea is set.',
          },
          package: {
            type: 'string',
            description: 'Development package. Defaults to the local package (e.g. "$TMP").',
          },
          transport_request: {
            type: 'string',
            description:
              'Transport request number (e.g. DEVK900123). Only needed when package is transportable; ' +
              'omit for the local package.',
          },
        },
        required: ['provider_name', 'technical_name', 'description'],
      },
    },
    {
      name: 'bw_create_ckf',
      description:
        'Create a reusable Calculated Key Figure (CKF) on an InfoProvider. The formula is passed ' +
        'as an operator/operand tree in the same node syntax `bw_update_query_key_figures` uses for ' +
        '"add_formula", so a tree read back from `bw_get_ckf` (field formula_tree) can be written ' +
        'again unchanged. Records to a transport when package and transport_request are given, and ' +
        'reports in "recorded_in" where the entry actually landed.',
      inputSchema: {
        type: 'object',
        properties: {
          provider_name: {
            type: 'string',
            description: 'InfoProvider the CKF is defined on (e.g. a CompositeProvider).',
          },
          technical_name: { type: 'string', description: 'Technical name of the new CKF.' },
          description: { type: 'string', description: 'Description of the CKF.' },
          formula: { type: 'object', description: "Formula tree. A node is one of: {\"type\":\"operator\",\"code\":\"+\",\"operands\":[...]} (codes as in the BW formula editor: + - * / , NDIV0, IF, MAX, %A, …); {\"type\":\"component\",\"component_name\":\"...\"} for a reusable CKF/RKF; {\"type\":\"key_figure\",\"name\":\"...\"} for a basic key figure InfoObject; {\"type\":\"variable\",\"variable_name\":\"...\"} for a formula variable; {\"type\":\"constant\",\"value\":100}. Operand counts are checked against the operator catalog before anything is written." },
          decimals: { type: 'integer', description: 'Number of decimal places (0-9). Server default when omitted.' },
          exception_aggregation: {
            type: 'object',
            description:
              'Exception aggregation of the CKF itself, e.g. { "type": "SUM", "reference_characteristic": ' +
              '"IOBJ_NAME" }. Needed for a weighted average: a helper CKF "unit value * quantity" with SUM over ' +
              'the finest characteristic, divided by the quantity in a second CKF. Without it the product is ' +
              'formed from values already summed up — numerically plausible and wrong. Standard aggregation ' +
              'when omitted.',
            properties: EXCEPTION_AGGREGATION_PROPS,
            required: ['type'],
          },
          properties: MEASURE_PROPERTIES,
          folder: { type: 'string', description: MEASURE_FOLDER_DESCRIPTION },
          info_area: { type: 'string', description: 'InfoArea the CKF is filed under.' },
          package: { type: 'string', description: 'Development package (default "$TMP").' },
          transport_request: { type: 'string', description: 'Transport request to record the CKF in.' },
        },
        required: ['provider_name', 'technical_name', 'description', 'formula'],
      },
    },
    {
      name: 'bw_update_ckf',
      description:
        'Change a reusable Calculated Key Figure: its formula, description, display and planning properties ' +
        'and folder. For the formula there are two call forms: pass "formula" to replace the whole ' +
        'expression, or "operations" for targeted edits that leave the rest of the formula untouched — ' +
        'the usual case being "add another summand to a sum" without having to know or rebuild the ' +
        'existing formula. All operations are applied to one document and written in a single save, so ' +
        'a rejected operation leaves the stored formula unchanged rather than half edited.',
      inputSchema: {
        type: 'object',
        properties: {
          component_name: { type: 'string', description: 'Technical name of the CKF.' },
          description: { type: 'string', description: 'New description.' },
          formula: {
            type: 'object',
            description: 'Replacement formula tree (mutually exclusive with "operations"). ' + "Formula tree. A node is one of: {\"type\":\"operator\",\"code\":\"+\",\"operands\":[...]} (codes as in the BW formula editor: + - * / , NDIV0, IF, MAX, %A, …); {\"type\":\"component\",\"component_name\":\"...\"} for a reusable CKF/RKF; {\"type\":\"key_figure\",\"name\":\"...\"} for a basic key figure InfoObject; {\"type\":\"variable\",\"variable_name\":\"...\"} for a formula variable; {\"type\":\"constant\",\"value\":100}. Operand counts are checked against the operator catalog before anything is written.",
          },
          decimals: { type: 'integer', description: 'Number of decimal places (0-9).' },
          exception_aggregation: {
            description:
              'Exception aggregation of the CKF itself, e.g. { "type": "SUM", "reference_characteristic": ' +
              '"IOBJ_NAME" }, or false (null is accepted too) to return to standard aggregation. Independent ' +
              'of "formula" / "operations": the formula stays as it is. Takes back unchanged what bw_get_ckf ' +
              'reports in exception_aggregation.',
            properties: EXCEPTION_AGGREGATION_PROPS,
          },
          operations: {
            type: 'array',
            description: 'Targeted edits on the existing formula, applied in order.',
            items: {
              type: 'object',
              properties: {
                action: {
                  type: 'string',
                  enum: ['append_operand', 'remove_operand'],
                  description:
                    'append_operand: join an operand to the existing formula. remove_operand: drop the ' +
                    'operand referencing a given component. In BW a sum of N summands is a left-nested ' +
                    'chain of binary operators, so appending wraps the existing formula rather than ' +
                    'adding a third operand, and removing replaces the operator holding the operand ' +
                    'with its sibling. Both keep every other operand and their order intact.',
                },
                operand: { type: 'object', description: 'Operand to add (append_operand). ' + "Formula tree. A node is one of: {\"type\":\"operator\",\"code\":\"+\",\"operands\":[...]} (codes as in the BW formula editor: + - * / , NDIV0, IF, MAX, %A, …); {\"type\":\"component\",\"component_name\":\"...\"} for a reusable CKF/RKF; {\"type\":\"key_figure\",\"name\":\"...\"} for a basic key figure InfoObject; {\"type\":\"variable\",\"variable_name\":\"...\"} for a formula variable; {\"type\":\"constant\",\"value\":100}. Operand counts are checked against the operator catalog before anything is written." },
                operator: {
                  type: 'string',
                  description: 'Operator joining the new operand to the formula (append_operand). Default "+".',
                },
                before: {
                  type: 'boolean',
                  description: 'Put the new operand left of the operator instead of right (append_operand).',
                },
                component_name: {
                  type: 'string',
                  description: 'Component whose operand is removed (remove_operand).',
                },
              },
              required: ['action'],
            },
          },
          properties: MEASURE_PROPERTIES,
          folder: { type: 'string', description: MEASURE_FOLDER_DESCRIPTION + ' An empty string takes the key figure out of its folder.' },
          transport_request: { type: 'string', description: 'Transport request to record the change in.' },
        },
        required: ['component_name'],
      },
    },
    {
      name: 'bw_update_rkf',
      description:
        'Change a reusable Restricted Key Figure in place: description, base (a basic key figure or a ' +
        'reusable RKF/CKF), restrictions, display and planning properties and folder. A base that leads ' +
        'back to the RKF itself is refused. The UID stays the same, so references from CKFs, structures and queries stay ' +
        'intact — unlike the delete-and-recreate that was the only correction path before, which is ' +
        'impossible once the RKF is referenced anywhere and blocked entirely on tiers where deletion ' +
        'is disabled. "restrictions" replaces the full set of characteristic restrictions when given.',
      inputSchema: {
        type: 'object',
        properties: {
          component_name: { type: 'string', description: 'Technical name of the RKF.' },
          description: { type: 'string', description: 'New description.' },
          base_key_figure: { type: 'string', description: 'New base: a basic key figure InfoObject.' },
          base_component: { type: 'string', description: 'New base: a reusable RKF or CKF (e.g. "CKF_NAME").' },
          restrictions: {
            type: 'array',
            description:
              'Replaces ALL characteristic restrictions, one entry per characteristic; an empty list removes them. ' +
              'Variables no restriction uses any more are taken out of the key figure.',
            items: RKF_RESTRICTION_ITEM,
          },
          properties: MEASURE_PROPERTIES,
          folder: { type: 'string', description: MEASURE_FOLDER_DESCRIPTION + ' An empty string takes the key figure out of its folder.' },
          transport_request: { type: 'string', description: 'Transport request to record the change in.' },
        },
        required: ['component_name'],
      },
    },
    {
      name: 'bw_create_structure',
      description:
        'Create a reusable structure on an InfoProvider — the object reporting queries embed as an ' +
        'axis, so that one definition drives all of them. A member shows a reusable CKF/RKF or a basic ' +
        'key figure (optionally restricted), calculates a formula from other members, or is a selection ' +
        'on characteristics alone; a structure of such selections serves as the characteristic structure ' +
        'of a query. With from_query the structure a query defines for itself is saved as the reusable ' +
        'structure and the query uses it from then on.',
      inputSchema: {
        type: 'object',
        properties: {
          provider_name: {
            type: 'string',
            description: 'InfoProvider the structure is defined on. Not needed with from_query: the structure goes on the InfoProvider of that query.',
          },
          technical_name: { type: 'string', description: 'Technical name of the new structure.' },
          description: { type: 'string', description: 'Description of the structure.' },
          members: {
            type: 'array',
            description:
              'Members, in display order. Can be added later with bw_update_structure. Each member takes one of ' +
              'component_name, key_figure or formula; restrictions alone make a selection member without a key figure.',
            items: {
              type: 'object',
              properties: {
                component_name: { type: 'string', description: 'Reusable CKF/RKF the member shows.' },
                key_figure: { type: 'string', description: 'Basic key figure InfoObject the member shows.' },
                formula: {
                  type: 'object',
                  description:
                    'Formula the member calculates, with the node shape of bw_update_query_key_figures add_formula. ' +
                    'A member operand ({ "type": "member", "description": "..." } or "member_id") and a component ' +
                    'operand name members of this structure that precede the formula in the list.',
                },
                exception_aggregation: {
                  type: 'object',
                  description: 'Exception aggregation of a formula member: { "type": "AVG", "reference_characteristic": "IOBJ_NAME" }.',
                  properties: EXCEPTION_AGGREGATION_PROPS,
                },
                restrictions: {
                  type: 'array',
                  description:
                    'Characteristic restrictions of the member, one entry per characteristic. With component_name or ' +
                    'key_figure they narrow that key figure; on their own they make a selection member. Variables ' +
                    'named here are embedded in the structure.',
                  items: MEMBER_RESTRICTION_ITEM,
                },
                description: {
                  type: 'string',
                  description: 'Member text (defaults to the referenced name). Required for a formula or selection member.',
                },
                properties: { type: 'object', description: 'Display and planning properties of the member.' },
              },
            },
          },
          from_query: {
            type: 'string',
            description:
              'Technical name of a query (e.g. "QUERY_NAME") whose own structure is saved as this reusable structure, ' +
              'members and display settings included. The query then uses the new structure in its place, and its ' +
              'formulas, cells, exceptions and conditions follow. Not together with members.',
          },
          query_structure: {
            type: 'string',
            enum: ['key_figures', 'characteristics'],
            description: 'With from_query: which structure of the query is taken (default "key_figures").',
          },
          visibility: {
            type: 'string',
            enum: ['Standard', 'SwitchableViaVariable'],
            description:
              'Which members are shown: "Standard" (all, the default) or "SwitchableViaVariable" (chosen at runtime; ' +
              'BW then asks for a technical name on every member).',
          },
          suppress_zeros: {
            type: 'boolean',
            description: 'Whether the zero suppression of a query applies to this structure (default true).',
          },
          info_area: { type: 'string', description: 'InfoArea the structure is filed under.' },
          package: { type: 'string', description: 'Development package (default "$TMP").' },
          transport_request: { type: 'string', description: 'Transport request to record the structure in.' },
        },
        required: ['technical_name', 'description'],
      },
    },
    {
      name: 'bw_update_structure',
      description:
        'Change a reusable structure: add, remove, duplicate or re-configure members, and set its display ' +
        'settings (visibility, zero suppression). The change reaches every ' +
        'query that embeds the structure — which is the point, and the reason this goes at the ' +
        'structure itself rather than through one query that happens to use it. All operations are ' +
        'applied to one document and written in a single save.',
      inputSchema: {
        type: 'object',
        properties: {
          component_name: { type: 'string', description: 'Technical name of the structure.' },
          description: { type: 'string', description: 'New description of the structure itself.' },
          visibility: {
            type: 'string',
            enum: ['Standard', 'SwitchableViaVariable'],
            description:
              'Which members are shown: "Standard" (all) or "SwitchableViaVariable" (chosen at runtime; BW then asks ' +
              'for a technical name on every member).',
          },
          suppress_zeros: {
            type: 'boolean',
            description: 'Whether the zero suppression of a query applies to this structure.',
          },
          operations: {
            type: 'array',
            description: 'Member operations, applied in order. Optional when only description, visibility or suppress_zeros change.',
            items: {
              type: 'object',
              properties: {
                action: {
                  type: 'string',
                  enum: ['add_member', 'remove_member', 'set_member_properties', 'duplicate_member'],
                  description:
                    'add_member: insert a member — one of component_name, key_figure or formula, or restrictions ' +
                    'alone for a selection member without a key figure. remove_member / set_member_properties / ' +
                    'duplicate_member: act on an existing member, matched by member_id, description ' +
                    'or component_name. set_member_properties changes properties, moves the member ' +
                    '(position / parent), or both — at least one of the three is required. duplicate_member ' +
                    'copies the member with everything nested under it and places the copy right after it; ' +
                    'properties apply to the copy (e.g. a new description).',
                },
                component_name: { type: 'string', description: 'Reusable CKF/RKF the member shows, or matches on.' },
                key_figure: { type: 'string', description: 'Basic key figure the member shows (add_member).' },
                formula: {
                  type: 'object',
                  description:
                    'add_member: formula the member calculates, with the node shape of bw_update_query_key_figures ' +
                    'add_formula. Member and component operands name members of this structure.',
                },
                exception_aggregation: {
                  type: 'object',
                  description: 'add_member: exception aggregation of a formula member.',
                  properties: EXCEPTION_AGGREGATION_PROPS,
                },
                restrictions: {
                  type: 'array',
                  description:
                    'add_member: characteristic restrictions, one entry per characteristic. With component_name or ' +
                    'key_figure they narrow that key figure; on their own they make a selection member (description required).',
                  items: MEMBER_RESTRICTION_ITEM,
                },
                member_id: { type: 'string', description: 'Member id — the unambiguous matcher.' },
                description: { type: 'string', description: 'Member text (set on add, matches on the others).' },
                properties: {
                  type: 'object',
                  description:
                    'Display and planning properties. Only the fields given are changed. Optional on ' +
                    'set_member_properties when position or parent is given. On duplicate_member they apply to the copy.',
                },
                parent: {
                  type: 'string',
                  description:
                    'Parent member, by id or description. add_member: nest the new member under it. ' +
                    'set_member_properties: move the member under it; an empty string moves it to the top ' +
                    'level; omitted, the member keeps its current parent.',
                },
                position: {
                  type: 'integer',
                  description:
                    'Position among the siblings (0-based). add_member: appends when omitted. ' +
                    'set_member_properties: moves the member to this position among its (new) siblings; ' +
                    'with only parent given, it goes last.',
                },
              },
              required: ['action'],
            },
          },
          transport_request: { type: 'string', description: 'Transport request to record the change in.' },
        },
        required: ['component_name'],
      },
    },
    {
      name: 'bw_query_data',
      description:
        'Execute a BW query or preview data from a provider (CompositeProvider, aDSO, etc.) via the BICS reporting endpoint. ' +
        'ALWAYS call the appropriate read tool first before querying data: ' +
        'bw_get_composite_provider for a CompositeProvider (is_provider=true), ' +
        'bw_get_adso for an aDSO (is_provider=true), ' +
        'bw_get_query for a BEx Query — this gives you the available fields, key figures, ' +
        'and the query structure before you attempt a data call. ' +
        'Then perform a GET (no state/variables) first to discover the current axis layout, ' +
        'characteristic ids, variables, and background filters before sending any POST. ' +
        'IMPORTANT — always call bw_get_filter_values before applying any filter or variable value. ' +
        'This is the only way to know the correct internal key format for a characteristic ' +
        '(e.g. date/time characteristics like 0CALMONTH, 0CALYEAR, 0CALDAY may use non-obvious formats). ' +
        'Never guess or assume filter value formats — always look them up first. ' +
        'If the GET response shows inputRequired="true", variables must be filled via POST before data is available. ' +
        'If unsure whether a BEx Query exists for the desired analysis, use bw_search or bw_list_contents first ' +
        'before falling back to a direct provider call (is_provider=true). ' +
        'Result is rendered as a formatted table with hierarchy indentation. ' +
        'KEY FIGURE STRUCTURE FILTER: to restrict which key figures appear in the result, apply filterValues ' +
        'directly on the structure dimension (isStructure=true) in state.infoObjects — use the technical name ' +
        'of the calculated or restricted key figure as the low value (e.g. "CKF_NAME" or "RKF_NAME"). ' +
        'Hierarchical children of the filtered member are included automatically. ' +
        'This is the correct approach because ad-hoc threshold filters on key figure values are not supported ' +
        'via the state mechanism; only structure-member selection is possible this way. ' +
        'CRITICAL: variable id and name values in the variablesContainer are session-specific ' +
        'and change between GET calls. Always extract variable id and name exactly from the ' +
        'variablesContainer in the GET response and use them immediately in the next POST — ' +
        'never reuse IDs from a previous GET call or from bw_get_query output. ' +
        'The variable name includes trailing spaces and a 4-digit suffix (e.g. "VARNAME                       0004") ' +
        'that must be copied verbatim from the GET response. ' +
        'format="raw" returns XML.',
      inputSchema: {
        type: 'object',
        properties: {
          comp_id: {
            type: 'string',
            description: 'BEx Query name or InfoProvider name (ADSO, HCPR, etc.) to query.',
          },
          is_provider: {
            type: 'boolean',
            description:
              'Set to true when comp_id is an InfoProvider name (CompositeProvider, aDSO, etc.) ' +
              'rather than a BEx Query name. Adds the required "!" prefix to the compid URL parameter. ' +
              'If unsure whether a query exists for the desired analysis, use bw_search or ' +
              'bw_list_contents first to check before falling back to a direct provider call.',
          },
          format: {
            type: 'string',
            enum: ['text', 'raw'],
            description: '"text" (default): structured human-readable output. "raw": raw XML response body.',
          },
          state: {
            type: 'object',
            description:
              'Axis layout and optional per-characteristic filters. ' +
              'Rows and columns show exactly what the state lists there, in the order given, and everything else ' +
              'drops out of the result — the key figure structure too, which leaves no data. So list the complete ' +
              'layout wanted on ROWS and COLUMNS, structures included. Characteristics staying on FREE need not be listed. ' +
              'id values must come from the GET metadata response.',
            properties: {
              infoObjects: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    name: { type: 'string', description: 'InfoObject technical name.' },
                    id: { type: 'string', description: 'id from the GET metadata response.' },
                    axis: { type: 'string', enum: ['ROWS', 'COLUMNS', 'FREE'], description: 'Target axis.' },
                    hierarchy: {
                      type: 'object',
                      description:
                        'Not applied by BW: the display hierarchy always comes from the query definition (bw_get_query shows it; change it with bw_update_query_characteristic), and a different one here is reported under "Not applied". ' +
                        'Not needed to filter on a hierarchy node.',
                      properties: {
                        id: { type: 'string', description: 'Hierarchy id attribute from GET response.' },
                        name: { type: 'string', description: 'Hierarchy name (technical name).' },
                        hryId: { type: 'string', description: 'hryId attribute (display name / variant).' },
                        hryDateFrom: { type: 'string', description: 'Validity from date (YYYYMMDD). Defaults to 00000000.' },
                        hryDateTo: { type: 'string', description: 'Validity to date (YYYYMMDD). Defaults to 99991231.' },
                      },
                      required: ['id', 'name', 'hryId'],
                    },
                    filterValues: {
                      type: 'array',
                      description:
                        'Optional filter selections for this characteristic. ' +
                        'Also works on structure dimensions (isStructure=true on ROWS or COLUMNS): ' +
                        'set low to the technical name of a key figure, calculated key figure, or restricted key figure ' +
                        '(e.g. "CKF_NAME") to restrict the result to that structure member and its children. ' +
                        'This is the only supported way to filter by key figure in BICS.',
                      items: {
                        type: 'object',
                        properties: {
                          low: { type: 'string', description: 'Filter value in external key format (e.g. altName or CHAVL_EXT). Use this for members that have a named external key.' },
                          lowInt: { type: 'string', description: 'Filter value in internal key format (e.g. GUID like 00O2...). Use when the member has no altName and only an internal GUID is known, and always for a hierarchy node: the node name as bw_get_hierarchy shows it. Sends presentationMode="INT" in BICS XML.' },
                          lowText: { type: 'string', description: 'Display text for the value (optional).' },
                          high: { type: 'string', description: 'Upper bound for interval operator BT, in the same format as the lower bound (internal with lowInt, external with low).' },
                          op: { type: 'string', description: 'Operator: EQ (default), BT, GT, LT, GE, LE.' },
                          sign: { type: 'string', description: 'I=include (default), E=exclude.' },
                          nodeId: { type: 'number', description: 'Node selection mode: 0=leaf member (default), 1=hierarchy node of the display hierarchy of the query. Pass the node as lowInt; set nodeType for a text node.' },
                          nodeType: { type: 'string', description: 'InfoObject of the hierarchy node: "0HIER_NODE" for a text node, otherwise the characteristic (the default with nodeId=1). bw_get_hierarchy shows which a node is. BW turns an excluded node into an included one; that is reported under "Not applied".' },
                        },
                      },
                    },
                  },
                  required: ['name', 'id', 'axis'],
                },
              },
            },
            required: ['infoObjects'],
          },
          variables: {
            type: 'array',
            description:
              'Variable values to fill. name must match exactly as returned by GET (may contain trailing spaces). ' +
              'id and other metadata fields come from the GET variablesContainer response.',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', description: 'Variable technical name (exact, including trailing spaces).' },
                id: { type: 'string', description: 'Variable id from the GET response.' },
                txt: { type: 'string', description: 'Variable label (optional, for readability).' },
                altName: { type: 'string', description: 'altName from the GET response (optional).' },
                type: { type: 'string', description: 'Variable type (default "charMember").' },
                inputEnabled: { type: 'boolean', description: 'Whether the variable accepts input (default true).' },
                mandatory: { type: 'boolean', description: 'Whether the variable is mandatory.' },
                iobj: { type: 'string', description: 'InfoObject the variable is based on.' },
                values: {
                  type: 'array',
                  description: 'List of select values to assign.',
                  items: {
                    type: 'object',
                    properties: {
                      low: { type: 'string', description: 'Value (CHAVL_INT internal key format).' },
                      high: { type: 'string', description: 'Upper bound for interval (op=BT).' },
                      op: { type: 'string', description: 'Operator: EQ (default) or BT.' },
                      sign: { type: 'string', description: 'I=include (default).' },
                    },
                    required: ['low'],
                  },
                },
              },
              required: ['name', 'id', 'values'],
            },
          },
          from_row: {
            type: 'number',
            description: 'Start row for pagination (default 0).',
          },
          to_row: {
            type: 'number',
            description: 'End row for pagination (default 1000). The text answer says whether more rows follow and from which from_row to continue.',
          },
          with_statistics: {
            type: 'boolean',
            description: 'Append the timing of the call and the BW statistics of its navigation step: BW runtime by layer (OLAP, cache, authorizations, database, transfer), top events, records read and transferred, the effective "Operations in SAP HANA" setting, and how the HTTP time splits into BW runtime and transfer. Needs statistics switched on for the query or provider (transaction RSDDSTAT) and ADT DataPreview access.',
          },
          drill_operations: {
            type: 'array',
            description:
              'Optional. Expand or collapse hierarchy nodes or key figure structure nodes in the current result. ' +
              'Each operation targets one node by its 1-based tuple index. ' +
              'drill_state: 3 = expand, 2 = collapse. ' +
              'element_idx: which dimension within the tuple (1 = first, 2 = second, etc.) — ' +
              'use 2 when ROWS has multiple dimensions and the target node is on the second one. ' +
              'Requires the full state and variables to be sent again in the same POST (stateless endpoint). ' +
              'Use after an initial bw_query_data call to drill into a collapsed structure node or hierarchy node.',
            items: {
              type: 'object',
              properties: {
                axis: { type: 'string', enum: ['ROWS', 'COLUMNS'] },
                drill_state: { type: 'number', description: '3 = expand, 2 = collapse.' },
                tuple_idx: { type: 'number', description: '1-based index of the tuple in the current result.' },
                element_idx: { type: 'number', description: '1-based index of the dimension within the tuple.' },
              },
              required: ['axis', 'drill_state', 'tuple_idx', 'element_idx'],
            },
          },
        },
        required: ['comp_id'],
      },
    },
    {
      name: 'bw_query_statistics',
      description:
        'Read the BW query statistics (RSDDSTAT) of any frontend, as RSRT statistics and ST03 show them, without SAP GUI. ' +
        'With query_name or provider: the executions in a time window (default the last 24 hours) — count, the last ' +
        'execution and its user, executions per user, min / median / p90 / max runtime (over the latest 5,000 when ' +
        'there are more), plus the breakdown of the slowest ones. With step_uid: one ' +
        'navigation step in full — BW runtime by layer, top events, records read and transferred, the effective ' +
        '"Operations in SAP HANA" setting and the data manager time per provider. Statistics must be switched on for ' +
        'the object (transaction RSDDSTAT). To measure one call of this server, use bw_query_data with_statistics instead.',
      inputSchema: {
        type: 'object',
        properties: {
          query_name: { type: 'string', description: 'Query whose executions to read (e.g. "QUERY_NAME").' },
          provider: { type: 'string', description: 'InfoProvider queried directly, as bw_query_data with is_provider does (e.g. "PROVIDER_NAME").' },
          step_uid: { type: 'string', description: 'One navigation step, as shown in an earlier answer.' },
          from: { type: 'string', description: 'Start of the window, ISO date or timestamp (UTC unless an offset is given).' },
          to: { type: 'string', description: 'End of the window (default now).' },
          hours: { type: 'number', description: 'Window length when from is not given (default 24).' },
          slowest: { type: 'number', description: 'How many of the slowest executions to break down (default 3, at most 10, 0 for none).' },
        },
      },
    },
    {
      name: 'bw_list_afo_workbooks',
      description:
        'List the Analysis for Office workbooks stored in BW, with the where-used list BW keeps for them: per workbook ' +
        'its text, document and file type, last change (user and time), its data sources (alias → query name, or an ' +
        'aggregation level or provider used directly), its planning functions and sequences, and the role menus and ' +
        'folders it is placed in. Answers "which workbooks use query X / planning function Y?" (used_object) and ' +
        '"which workbooks are in the menu of role Z?" (role) without downloading a workbook. ' +
        'Newest first. Workbooks kept only on a file share are not stored in BW and do not appear here.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Workbook technical name or pattern with * (e.g. "WORKBOOK_*").' },
          role: {
            type: 'string',
            description:
              'Only workbooks placed in the menu of a matching role: the role name, or a pattern with *, matched in full, ' +
              'or a term found in the role description (e.g. "ROLE_NAME" or "*APPLICATION*"). Not the workbooks a role is authorized for.',
          },
          used_object: {
            type: 'string',
            description: 'Only workbooks that use this object: a query name, planning function, planning sequence, aggregation level or provider (e.g. "QUERY_NAME").',
          },
          user: { type: 'string', description: 'Only workbooks last changed by this user.' },
          changed_from: { type: 'string', description: 'Only workbooks last changed on or after this date or timestamp (ISO, UTC).' },
          changed_to: { type: 'string', description: 'Only workbooks last changed on or before this date or timestamp (ISO, UTC).' },
          max_results: { type: 'number', description: 'How many workbooks to show (default 100, at most 1000); the total is always reported.' },
        },
      },
    },
    {
      name: 'bw_get_afo_workbook',
      description:
        'Fetch one Analysis for Office workbook stored in BW, as Analysis for Office opens it, without locking it. ' +
        'Returns its size, owner, last change, what the calling user may do with it, and its where-used list and role ' +
        'menus (as bw_list_afo_workbooks). With save_path the file is written to disk — only when the server runs ' +
        'locally; with include_content it comes back as base64. BW checks the caller\'s authorization for the workbook. ' +
        'Needs the SOAP RFC service (/sap/bc/soap/rfc) to be active; the answer says so when it is not.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Workbook technical name (e.g. "WORKBOOK_NAME").' },
          save_path: {
            type: 'string',
            description:
              'Local file or directory to save the workbook to. An existing directory, or a path ending in a slash, gets the ' +
              'workbook name and file type; a file name without an extension gets the file type. Local server only.',
          },
          overwrite: { type: 'boolean', description: 'Replace an existing file at save_path (default false).' },
          include_content: { type: 'boolean', description: 'Return the file as base64 (default false). Large: about 4/3 of the file size.' },
        },
        required: ['name'],
      },
    },
    {
      name: 'bw_save_afo_workbook',
      description:
        'Save an Analysis for Office workbook to BW, as Analysis for Office does, and optionally place it in a role menu. ' +
        'Typical use: fetch a workbook with bw_get_afo_workbook, change it, save it back under a new name. ' +
        'If a workbook of that name exists, nothing is saved unless overwrite is true — confirm with the user before passing it. ' +
        'The where-used list is built from the workbook itself (queries, planning functions and sequences, BPC model); a data ' +
        'source of another kind stops the save. With role (and folder) the workbook is added to that role menu, once. ' +
        'BW checks the caller\'s authorization and locks. Needs the SOAP RFC service (/sap/bc/soap/rfc).',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Technical name to save under (e.g. "WORKBOOK_NAME").' },
          file_path: { type: 'string', description: 'Local .xlsx/.xlsm file to save. Local server only.' },
          content_base64: { type: 'string', description: 'The workbook as base64, instead of file_path.' },
          description: {
            type: 'string',
            description: 'Workbook text, at most 60 characters. Required for a new workbook; an existing one keeps its text when omitted.',
          },
          overwrite: { type: 'boolean', description: 'Replace an existing workbook of the same name (default false). Only after the user confirmed it.' },
          role: { type: 'string', description: 'Role whose menu the workbook is added to (e.g. "ROLE_NAME").' },
          folder: { type: 'string', description: 'Folder path inside the role menu, separated by "/" (e.g. "Planning/Prices"); default the top level.' },
        },
        required: ['name'],
      },
    },
    {
      name: 'bw_get_filter_values',
      description:
        'Look up valid characteristic values for use in query filters or variable inputs. ' +
        'Returns CHAVL_INT (internal key) — always use this value when setting filter selectValues or variable inputs; ' +
        'CHAVL_EXT and CHAVL_INT often differ for date-type characteristics. ' +
        'Supports wildcard search: use "*" to return all values, "2022*" for prefix match. ' +
        'Optionally scope results to a specific InfoProvider (recommended when values differ by provider).',
      inputSchema: {
        type: 'object',
        properties: {
          characteristic_name: {
            type: 'string',
            description: 'InfoObject technical name to get values for (e.g. "IOBJ_NAME").',
          },
          search_string: {
            type: 'string',
            description: 'Wildcard search pattern. "*" returns all values up to max_rows. Prefix with text to filter (e.g. "2022*").',
          },
          info_provider: {
            type: 'string',
            description: 'Optional. Scopes the value list to a specific InfoProvider (ADSO, HCPR, etc.). Omit to read from master data directly.',
          },
          max_rows: {
            type: 'number',
            description: 'Maximum number of values to return (default 201).',
          },
        },
        required: ['characteristic_name', 'search_string'],
      },
    },
    {
      name: 'bw_get_roles',
      description:
        'Load the complete BW query role hierarchy as shown in the "Publish to Role" dialog. ' +
        'Returns all roles (ROLE nodes) and their folder structure (FOLDER nodes) with nodeids. ' +
        'Use this to discover role names and folder names needed for bw_set_query_roles. ' +
        'Optionally filter to roles whose name starts with a given prefix.',
      inputSchema: {
        type: 'object',
        properties: {
          role_filter: {
            type: 'string',
            description: 'Optional prefix to filter results. Only ROLE nodes whose name starts with this prefix are included (e.g. "BW:").',
          },
        },
        required: [],
      },
    },
    {
      name: 'bw_get_query_roles',
      description:
        'Get all roles and folders where a specific BW query is currently published. ' +
        'Returns the role name, description, and folder for each assignment. ' +
        'If the query is not published anywhere, returns a clear message.',
      inputSchema: {
        type: 'object',
        properties: {
          query_name: {
            type: 'string',
            description: 'Technical name of the BW query (case-insensitive).',
          },
        },
        required: ['query_name'],
      },
    },
    {
      name: 'bw_check_query_component',
      description:
        'Check the stored definition of a query component for inconsistencies: a query, a reusable structure, a filter, a restricted or ' +
        'calculated key figure, or a variable. Read-only. Returns the reusable components it uses, the size of its definition, elements that ' +
        'are referenced but not stored, inconsistent entries (orphaned cross references, formula steps without an operand) with whether they ' +
        'can be repaired automatically, the messages of the check, and whether the component is linked with copies on other InfoProviders. ' +
        'Use it when a query does not open, save or activate, and before changing a component that may have linked copies.',
      inputSchema: {
        type: 'object',
        properties: {
          component_name: {
            type: 'string',
            description: 'Technical name of the query component (e.g. "QUERY_NAME").',
          },
          version: {
            type: 'string',
            enum: ['M', 'A', 'B'],
            description: 'Object version to check: M (default, the current definition), A (active) or B (the backup version, where one exists).',
          },
          format: {
            type: 'string',
            enum: ['text', 'raw'],
            description: '"text" (default) for the summary, "raw" for the XML of the service.',
          },
        },
        required: ['component_name'],
      },
    },
    {
      name: 'bw_set_query_roles',
      description:
        'Publish or unpublish a BW query in a role or folder. ' +
        'action "add": assigns the query to the given role or folder. ' +
        'action "remove": removes the query from the given role or folder. ' +
        'Use bw_get_roles to discover role/folder names and bw_get_query_roles to see current assignments.',
      inputSchema: {
        type: 'object',
        properties: {
          query_name: {
            type: 'string',
            description: 'Technical name of the BW query (case-insensitive).',
          },
          action: {
            type: 'string',
            enum: ['add', 'remove'],
            description: '"add" to publish, "remove" to unpublish.',
          },
          target_name: {
            type: 'string',
            description:
              'For target_type "role": the name attribute of the ROLE node (e.g. from bw_get_roles). ' +
              'For target_type "folder": the txt (display name) of the FOLDER node.',
          },
          target_type: {
            type: 'string',
            enum: ['role', 'folder'],
            description: '"role" to assign at role level, "folder" to assign into a specific subfolder.',
          },
          parent_role_name: {
            type: 'string',
            description: 'Required when target_type is "folder". The name attribute of the parent ROLE node that contains the target folder.',
          },
        },
        required: ['query_name', 'action', 'target_name', 'target_type'],
      },
    },
    {
      name: 'bw_get_role_queries',
      description:
        'List all BW queries published in BW roles (via the "Publish to Role" mechanism). ' +
        'Returns each role with its assigned queries, including technical name, description, object type, and InfoProvider. ' +
        'Note: only SAP_BW_QUERY objects are returned; PFCG menu entries of other types (e.g. AFO workbooks added as transactions) are not included. ' +
        'Use role_name to filter to a specific role; omit it to see all roles with published queries.',
      inputSchema: {
        type: 'object',
        properties: {
          role_name: {
            type: 'string',
            description: 'Optional. Technical name of the role to filter by (e.g. from bw_get_roles). Omit to return all roles.',
          },
        },
        required: [],
      },
    },
    {
      name: 'bw_get_dataflow',
      description:
        'Trace the data flow graph for a BW object. ' +
        'Returns a tree (≤ 30 nodes) or flat table (> 30 nodes) showing all connected objects ' +
        '(ADSO, RSDS, TRFN, DTPA, TRCS, IOBJ, HCPR, LSYS, ELEM) with their type, name, description, and status. ' +
        'BW direction convention: "upwards" traverses towards BW target objects (ADSO, TRFN, TRCS, IOBJ); ' +
        '"downwards" traverses towards source systems (LSYS, RSDS). ' +
        'Use this to understand the full lineage of an object without navigating each connection manually. ' +
        'IMPORTANT: Always print the complete tool result verbatim as a fenced code block in your chat response — never omit or summarize it.',
      inputSchema: {
        type: 'object',
        properties: {
          object_name: {
            type: 'string',
            description: 'Technical name of the BW object (e.g. "ADSO_NAME", "DS_NAME").',
          },
          object_type: {
            type: 'string',
            description: 'BW object type: ADSO, RSDS, HCPR, TRFN, DTPA, IOBJ, TRCS, LSYS.',
          },
          source_system: {
            type: 'string',
            description: 'Required when object_type is RSDS. Logical source system name (e.g. "LSYS_NAME").',
          },
          direction: {
            type: 'string',
            enum: ['upwards', 'downwards', 'both'],
            description: 'Direction to traverse: "upwards" (towards BW target objects: ADSO, TRFN, TRCS, IOBJ), "downwards" (towards source systems: LSYS, RSDS), or "both". Default "both".',
          },
          levels: {
            type: 'number',
            description: 'Number of levels to expand in each direction. -1 = all levels (default).',
          },
          format: {
            type: 'string',
            enum: ['text', 'raw'],
            description: 'Output format. "text" (default): tree or flat table. "raw": raw XML from BW.',
          },
        },
        required: ['object_name', 'object_type'],
      },
    },
    {
      name: 'bw_get_open_hub',
      description:
        'Read an Open Hub Destination (TLOGO DEST) definition — destination type, DB table, InfoArea, ' +
        'package, status, database properties (write mode, technical key, connection) or file properties ' +
        '(type, name, location, separator), third-party properties, RFC notification flags, and the ' +
        'complete output field list with type/length, InfoObject binding, conversion routine, ' +
        'compounding, key flag and external format.',
      inputSchema: {
        type: 'object',
        properties: {
          open_hub_name: {
            type: 'string',
            description: 'Technical name of the Open Hub Destination (e.g. "OBJECT_NAME").',
          },
        },
        required: ['open_hub_name'],
      },
    },
    {
      name: 'bw_create_open_hub',
      description:
        'Create an Open Hub Destination (TLOGO DEST) from a template object: the server copies the fields ' +
        'and key of the given aDSO, CompositeProvider or query and generates the DB table name. ' +
        'destination_type "TAB" writes into a database table (write mode, technical key, connection), ' +
        '"FILE" into a flat file (CSV, fixed length or XML; on the application server or the local workstation). ' +
        'Created inactive — call bw_activate with object_type "dest" and lock_handle "" afterwards, ' +
        'then bw_create_dtp with target_type "DEST" to load it.',
      inputSchema: {
        type: 'object',
        properties: {
          open_hub_name: {
            type: 'string',
            description: 'Technical name of the new Open Hub Destination (e.g. "OBJECT_NAME").',
          },
          description: {
            type: 'string',
            description: 'Description / label.',
          },
          info_area: {
            type: 'string',
            description: 'InfoArea to create the destination in (e.g. "INFOAREA_NAME").',
          },
          package: {
            type: 'string',
            description: 'Development package (default "$TMP").',
          },
          destination_type: {
            type: 'string',
            enum: ['TAB', 'FILE'],
            description: 'TAB = database table, FILE = flat file. Default "TAB".',
          },
          template_object_name: {
            type: 'string',
            description: 'Technical name of the object whose fields and key are copied (an aDSO, a CompositeProvider or a query).',
          },
          template_object_type: {
            type: 'string',
            enum: ['ADSO', 'HCPR', 'QUERY'],
            description:
              'Type of the template object. Default "ADSO". "QUERY" copies the output of a query: its characteristics, and each key ' +
              'figure of the structure with its unit or currency field. The query must be released as an InfoProvider ' +
              '(bw_update_query_settings, used_as_infoprovider); the destination is then loaded through a transformation and a DTP ' +
              'with the query as source type "ELEM". In a table destination the key figure fields get the names FIELDNM001, FIELDNM002, ..., ' +
              'since a field name may have 16 characters and the server names them after the id of the structure member.',
          },
          write_mode: {
            type: 'string',
            enum: ['INSERT', 'DEL_INSERT', 'OVERWRITE'],
            description: 'TAB only. INSERT (default), DEL_INSERT (delete table contents, then insert) or OVERWRITE (needs a semantic key, not allowed with use_technical_key).',
          },
          use_technical_key: {
            type: 'boolean',
            description: 'TAB only. true = technical key (request, data package, record number) instead of the semantic key copied from the template. Default false.',
          },
          connection_type: {
            type: 'string',
            enum: ['LOCAL', 'SDA', 'DBCON'],
            description: 'TAB only. LOCAL (default) = BW database; SDA or DBCON need db_connection_name.',
          },
          db_connection_name: {
            type: 'string',
            description: 'TAB only. Name of the SDA or DBCON connection when connection_type is not LOCAL.',
          },
          file_type: {
            type: 'string',
            enum: ['CSV', 'FIXED', 'XML'],
            description: 'FILE only. CSV (default), FIXED (fixed length TXT) or XML.',
          },
          file_name: {
            type: 'string',
            description: 'FILE only. File name; default is the destination name with the extension of the file type (.CSV, .TXT, .XML).',
          },
          separator: {
            type: 'string',
            description: 'FILE only, CSV only. One character, default ";".',
          },
          file_on_app_server: {
            type: 'boolean',
            description: 'FILE only. true = file on the application server (server_name, directory, logical_file_name apply); false (default) = local workstation.',
          },
          server_name: {
            type: 'string',
            description: 'FILE only. Application server name when file_on_app_server is true.',
          },
          logical_file_name: {
            type: 'string',
            description: 'FILE only. Logical file name (transaction FILE) instead of file_name; application server only.',
          },
          directory: {
            type: 'string',
            description: 'FILE only. Directory for a file on the local workstation (required there). On the application server the server always uses its work directory on create.',
          },
        },
        required: ['open_hub_name', 'description', 'info_area', 'template_object_name'],
      },
    },
    {
      name: 'bw_update_open_hub',
      description:
        'Change an Open Hub Destination (TLOGO DEST): description, the database options of a table destination ' +
        '(write mode, technical key, connection), the file options of a file destination (type, name, separator, ' +
        'location, directory, logical file name), the semantic key, the external format of fields, the RFC notification, ' +
        'and the field list (add, remove or rename fields). The rules of the modeling tools apply: a technical key removes the ' +
        'semantic key and turns overwrite into delete-and-insert; overwrite needs a semantic key. The destination type ' +
        'itself is not switched. Saved inactive — call bw_activate with object_type "dest" and lock_handle "" afterwards. ' +
        'Every activation recreates the database table, so it is refused while the table holds data: delete the ' +
        'requests of the destination first (bw_delete_request, target_type "DEST").',
      inputSchema: {
        type: 'object',
        properties: {
          open_hub_name: { type: 'string', description: 'Technical name of the Open Hub Destination (e.g. "OBJECT_NAME").' },
          description: { type: 'string', description: 'New description / label.' },
          write_mode: { type: 'string', enum: ['INSERT', 'DEL_INSERT', 'OVERWRITE'], description: 'Table only. OVERWRITE needs a semantic key.' },
          use_technical_key: { type: 'boolean', description: 'Table only. true removes the semantic key (and turns OVERWRITE into DEL_INSERT); false allows key_fields again.' },
          connection_type: { type: 'string', enum: ['LOCAL', 'SDA', 'DBCON'], description: 'Table only. SDA or DBCON need db_connection_name.' },
          db_connection_name: { type: 'string', description: 'Table only. Connection name for SDA or DBCON; empty string clears it.' },
          key_fields: {
            type: 'array',
            items: { type: 'string' },
            description: 'Table only, without technical key. The complete semantic key in order, by field name as bw_get_open_hub lists it (including any $BIC$ prefix); an empty array clears the key.',
          },
          external_format_on: { type: 'array', items: { type: 'string' }, description: 'Fields to switch to external format; output type and length follow the modeling tools (CHAR with the display length, STRG for strings).' },
          external_format_off: { type: 'array', items: { type: 'string' }, description: 'Fields to switch back to internal format.' },
          file_type: { type: 'string', enum: ['CSV', 'FIXED', 'XML'], description: 'File only. The file name extension follows (.CSV, .TXT, .XML) unless file_name is given.' },
          file_name: { type: 'string', description: 'File only.' },
          separator: { type: 'string', description: 'File only, CSV only. One character.' },
          file_on_app_server: { type: 'boolean', description: 'File only. false moves the file to the local workstation and drops server name, logical file name and directory (pass directory for the workstation).' },
          server_name: { type: 'string', description: 'File only, application server only.' },
          logical_file_name: { type: 'string', description: 'File only, application server only. Logical file name (transaction FILE); an empty string returns to the physical file name.' },
          directory: { type: 'string', description: 'File only, local workstation only. On the application server the server always uses its work directory.' },
          send_notification_rfc: { type: 'boolean', description: 'Notify an RFC destination after a load; needs rfc_destination.' },
          rfc_destination: { type: 'string', description: 'RFC destination for the notification.' },
          dtp_external_program: { type: 'boolean', description: 'The DTP into this destination is started by an external program.' },
          fields: {
            type: 'array',
            description: 'Fields to add; existing fields are kept. A field bound to an InfoObject takes its type and length.',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', description: 'Field name (uppercase).' },
                infoobject_name: { type: 'string', description: 'InfoObject to bind the field to (omit for a plain field).' },
                type: { type: 'string', description: 'Data type (e.g. CHAR, NUMC, DEC, CURR, DATS).' },
                length: { type: 'number', description: 'Field length.' },
                label: { type: 'string', description: 'Field label.' },
                is_key: { type: 'boolean', description: 'Also add the field to the semantic key (table destination without technical key).' },
              },
              required: ['name', 'type', 'length', 'label'],
            },
          },
          remove_fields: { type: 'array', items: { type: 'string' }, description: 'Field names to remove, including from the key.' },
          rename_fields: {
            type: 'object',
            additionalProperties: { type: 'string' },
            description:
              'Fields to rename, as an object of current field name to new field name. A new name has at most 16 characters, starts with a ' +
              'letter and consists of letters, digits and underscores. The key keeps the field. A transformation into the destination ' +
              'loses the rule of a renamed field.',
          },
          transport: { type: 'string', description: 'Transport request to record the change on.' },
        },
        required: ['open_hub_name'],
      },
    },
    {
      name: 'bw_get_aggregation_level',
      description:
        'Read an Aggregation Level (TLOGO ALVL) definition — the planning-enabled view on top of ' +
        'an InfoProvider (aDSO or CompositeProvider) used for Integrated Planning / embedded BPC. ' +
        'Returns name, description, status, InfoArea, package, the underlying InfoProvider, ' +
        'and the full element list split into characteristics and key figures. ' +
        'Characteristics include type, length, conversion routine, base InfoObject, compounding, and dimension group. ' +
        'Key figures additionally include aggregation behavior, semantics (AMO/QUA/NUM), ' +
        'and the unit/currency reference (unit characteristic, fixed unit, or fixed currency).',
      inputSchema: {
        type: 'object',
        properties: {
          aggregation_level_name: {
            type: 'string',
            description: 'Technical name of the Aggregation Level (e.g. "OBJECT_NAME").',
          },
          format: {
            type: 'string',
            enum: ['text', 'raw'],
            description: '"text" (default): readable summary. "raw": the unmodified XML.',
          },
        },
        required: ['aggregation_level_name'],
      },
    },
    {
      name: 'bw_create_aggregation_level',
      description:
        'Create a new Aggregation Level (TLOGO ALVL) on top of a planning-enabled InfoProvider ' +
        '(aDSO or CompositeProvider), for Integrated Planning / embedded BPC. ' +
        'Sequence: lock → POST the shell → unlock → lock → PUT the field list → unlock. ' +
        'The Aggregation Level is created inactive — activate it with bw_activate using ' +
        'object_type "alvl" and lock_handle "". ' +
        'By default every characteristic and key figure of the InfoProvider is exposed; pass ' +
        'fields to restrict the selection. A selection needs at least one characteristic and one ' +
        'key figure, and it must contain every key field of the underlying provider, otherwise ' +
        'activation reports the missing ones. ' +
        'The InfoProvider must be planning-enabled, otherwise the create fails with a message ' +
        'saying it cannot serve as the basis of an aggregation level.',
      inputSchema: {
        type: 'object',
        properties: {
          aggregation_level_name: {
            type: 'string',
            description: 'Technical name of the new Aggregation Level (e.g. "OBJECT_NAME").',
          },
          label: {
            type: 'string',
            description: 'Description of the Aggregation Level.',
          },
          info_area: {
            type: 'string',
            description: 'InfoArea the Aggregation Level is created in (e.g. "AREA_NAME").',
          },
          info_provider: {
            type: 'string',
            description:
              'Technical name of the underlying planning-enabled InfoProvider — an aDSO or a ' +
              'CompositeProvider (e.g. "OBJECT_NAME").',
          },
          fields: {
            type: 'array',
            items: { type: 'string' },
            description:
              'Characteristics and key figures to expose, by their name on the InfoProvider ' +
              '(e.g. ["FIELD_NAME", "IOBJ_NAME"]). Omit to expose every field of the provider. ' +
              'Read the provider with bw_get_adso or bw_get_composite_provider to see the names. ' +
              'On a CompositeProvider the fields carry a generated prefix ("<prefix>-FIELD_NAME"); ' +
              'both that form and the bare name are accepted.',
          },
          package: {
            type: 'string',
            description: 'Development package. Defaults to "$TMP" (local, not transported).',
          },
          transport: {
            type: 'string',
            description: 'Transport request number. Required on systems with transport obligation.',
          },
        },
        required: ['aggregation_level_name', 'label', 'info_area', 'info_provider'],
      },
    },
    {
      name: 'bw_update_aggregation_level',
      description:
        'Add fields to or remove fields from an existing Aggregation Level (TLOGO ALVL). ' +
        'action "add_fields" exposes further characteristics or key figures of the underlying ' +
        'InfoProvider; action "remove_fields" drops them from the Aggregation Level. ' +
        'Fields already exposed (add) or not exposed at all (remove) are reported as skipped, ' +
        'not treated as errors. ' +
        'The Aggregation Level becomes inactive — activate it with bw_activate using ' +
        'object_type "alvl" and lock_handle "". ' +
        'A removal that would leave no characteristic or no key figure is refused before writing. ' +
        'On a CompositeProvider both the prefixed field name and the bare name are accepted.',
      inputSchema: {
        type: 'object',
        properties: {
          aggregation_level_name: {
            type: 'string',
            description: 'Technical name of the Aggregation Level (e.g. "OBJECT_NAME").',
          },
          action: {
            type: 'string',
            enum: ['add_fields', 'remove_fields'],
            description: 'Defaults to "add_fields".',
          },
          fields: {
            type: 'array',
            items: { type: 'string' },
            description:
              'Fields to add or remove (e.g. ["FIELD_NAME", "IOBJ_NAME"]). Names are resolved ' +
              'against the underlying InfoProvider.',
          },
          transport: {
            type: 'string',
            description: 'Transport request number. Required on systems with transport obligation.',
          },
        },
        required: ['aggregation_level_name', 'fields'],
      },
    },
    {
      name: 'bw_get_planning_function',
      description:
        'Read a Planning Function (TLOGO PLSE) definition — a planning operation ' +
        '(formula/FOX, copy, delete, repost, distribution, currency translation, custom exit, …) ' +
        'tied to an aggregation level for Integrated Planning / embedded BPC. ' +
        'Returns name, description, function type (planningServiceType), aggregation level, ' +
        'documentation, status, InfoArea, package, the characteristic usage list ' +
        '(role of each characteristic in the function), and the full parameter tree ' +
        'with nested structure and values. For FORMULA functions the FOX code surfaces ' +
        'as the value of the FLINE parameter. The block characteristics — every characteristic ' +
        'that is not to be changed — are listed separately: the function runs once per ' +
        'combination of their values, so records that differ in one of them never meet in ' +
        'the same call.',
      inputSchema: {
        type: 'object',
        properties: {
          planning_function_name: {
            type: 'string',
            description: 'Technical name of the Planning Function (e.g. "OBJECT_NAME").',
          },
          format: {
            type: 'string',
            enum: ['text', 'raw'],
            description: '"text" (default): readable summary. "raw": the unmodified XML.',
          },
        },
        required: ['planning_function_name'],
      },
    },
    {
      name: 'bw_update_planning_function',
      description:
        'Change an existing Planning Function (TLOGO PLSE): the characteristic usage ' +
        '(FIELDS_TO_BE_CHANGED / FIELD_FOR_CONDITIONS / NONE), the conditions, single-value ' +
        'parameter values (constant or variable, including the FOX code of a FORMULA function) ' +
        'and the description. Changes not passed stay as they are. The function is saved ' +
        'straight to the active version — there is no activation step. ' +
        'Before changing the code of a custom exit function, check the block characteristics ' +
        'with bw_get_planning_function: records meant to be combined in one call must not ' +
        'differ in any of them.',
      inputSchema: {
        type: 'object',
        properties: {
          planning_function_name: {
            type: 'string',
            description: 'Technical name of the Planning Function (e.g. "OBJECT_NAME").',
          },
          description: { type: 'string', description: 'New description.' },
          ...PLSE_CHANGE_PROPERTIES,
        },
        required: ['planning_function_name'],
      },
    },
    {
      name: 'bw_create_planning_function',
      description:
        'Create a Planning Function (TLOGO PLSE) of a given function type on an aggregation ' +
        'level. The server fills in the parameter skeleton of the function type and a usage of ' +
        'NONE for every characteristic; characteristic usage, conditions and parameter values ' +
        'can be passed right away and are applied after the create. Saved active — there is no ' +
        'activation step. Read an existing function of the same type with ' +
        'bw_get_planning_function to see which parameters a type has.',
      inputSchema: {
        type: 'object',
        properties: {
          planning_function_name: {
            type: 'string',
            description: 'Technical name of the new Planning Function, at most 20 characters (e.g. "OBJECT_NAME").',
          },
          label: { type: 'string', description: 'Description of the Planning Function.' },
          aggregation_level: {
            type: 'string',
            description: 'Aggregation Level the function works on (e.g. "OBJECT_NAME").',
          },
          function_type: {
            type: 'string',
            description:
              'Planning function type (e.g. "0RSPL_FORMULA", "0RSPL_COPY", "0RSPL_DELETE", or a custom type).',
          },
          info_area: {
            type: 'string',
            description: 'InfoArea. Defaults to the InfoArea of the aggregation level.',
          },
          package: { type: 'string', description: 'Package. Defaults to "$TMP".' },
          ...PLSE_CHANGE_PROPERTIES,
        },
        required: ['planning_function_name', 'label', 'aggregation_level', 'function_type'],
      },
    },
    {
      name: 'bw_get_planning_sequence',
      description:
        'Read a Planning Sequence (TLOGO PLSQ) definition — an ordered list of planning steps ' +
        'for Integrated Planning / embedded BPC. Returns name, description, InfoArea, package, ' +
        'status, and the ordered step list. Each step shows its kind (planning function, or manual input: an input template that only opens its filter), the aggregation level, ' +
        'the planning function (planning service), and the filter name.',
      inputSchema: {
        type: 'object',
        properties: {
          planning_sequence_name: {
            type: 'string',
            description: 'Technical name of the Planning Sequence (e.g. "OBJECT_NAME").',
          },
          format: {
            type: 'string',
            enum: ['text', 'raw'],
            description: '"text" (default): readable summary. "raw": the unmodified XML.',
          },
        },
        required: ['planning_sequence_name'],
      },
    },
    {
      name: 'bw_get_conversion_type',
      description:
        'Read a currency translation type (TLOGO CTRT) or a unit conversion type (TLOGO UOMT): source and ' +
        'target (fixed, from the record or chosen when converting, from an InfoObject or a variable), and for a ' +
        'currency the exchange rate type, the exchange rate, the rate type specifics, inverse, and the time ' +
        'reference; for a unit the factor determination and its InfoObject. Without kind both types are tried.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Technical name of the conversion type (e.g. "OBJECT_NAME").' },
          kind: { type: 'string', enum: ['currency', 'unit'], description: 'currency or unit; omit to try both.' },
          format: {
            type: 'string',
            enum: ['text', 'raw'],
            description: '"text" (default): readable summary. "raw": the unmodified XML.',
          },
        },
        required: ['name'],
      },
    },
    {
      name: 'bw_create_conversion_type',
      description:
        'Create a currency translation type (kind "currency", TLOGO CTRT) or a unit conversion type (kind "unit", ' +
        'TLOGO UOMT), saved straight to the active version — there is no activation step. Every option of the ' +
        'modeling tools is available. Source and target: data_dependent (the default; for a source the currency ' +
        'or unit of the record, for a target the one chosen when converting), fixed, infoobject or variable, each ' +
        'with name. Currency: exactly one of rate_type or rate_type_variable; optionally an exchange rate from an ' +
        'InfoObject, rate_specific, inverse, in_transformation_only, via_fi_modules (default true), and the time ' +
        'reference (default the current date). Unit: factors (default T006) and, for the InfoObject-based modes, ' +
        'factors_infoobject. The answer shows the object as stored, because the backend adjusts some combinations ' +
        'on save. A description is limited to 40 characters for a currency type and 60 for a unit type. ' +
        'Delete with bw_delete, object_type "ctrt" or "uomt".',
      inputSchema: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['currency', 'unit'], description: 'currency translation or unit conversion.' },
          name: { type: 'string', description: 'Technical name of the new conversion type (e.g. "OBJECT_NAME").' },
          description: { type: 'string', description: 'Description (at most 40 characters for currency, 60 for unit).' },
          source: {
            type: 'object',
            description: 'Source currency or unit. Default data_dependent.',
            properties: {
              kind: { type: 'string', enum: [...SIDE_KINDS] },
              name: { type: 'string', description: 'The currency or unit (fixed), the InfoObject, or the variable.' },
              quantity_attribute: { type: 'string', description: 'Unit with kind infoobject: the attribute carrying the quantity.' },
            },
            required: ['kind'],
          },
          target: {
            type: 'object',
            description: 'Target currency or unit. Default data_dependent.',
            properties: {
              kind: { type: 'string', enum: [...SIDE_KINDS] },
              name: { type: 'string', description: 'The currency or unit (fixed), the InfoObject, or the variable.' },
              quantity_attribute: { type: 'string', description: 'Unit with kind infoobject: the attribute carrying the quantity.' },
            },
            required: ['kind'],
          },
          rate_type: { type: 'string', description: 'Currency: exchange rate type (e.g. "M").' },
          rate_type_variable: { type: 'string', description: 'Currency: variable that supplies the exchange rate type, instead of rate_type.' },
          exchange_rate_infoobject: { type: 'string', description: 'Currency: InfoObject that supplies the exchange rate; omit for the rate from the rate tables.' },
          rate_specific: { type: 'string', enum: [...RATE_SPECIFIC], description: 'Currency: which rate of the rate type to use (default No).' },
          inverse: { type: 'boolean', description: 'Currency: use the inverse rate.' },
          in_transformation_only: { type: 'boolean', description: 'Currency: offered in transformations only.' },
          via_fi_modules: { type: 'boolean', description: 'Currency: translate through the FI modules (default true).' },
          time: {
            type: 'object',
            description: 'Currency: the time reference of the rate. Default: the current date.',
            properties: {
              kind: { type: 'string', enum: [...TIME_KINDS] },
              date: { type: 'string', description: 'key_date: the date (YYYY-MM-DD).' },
              variable: { type: 'string', description: 'variable: the date variable.' },
              characteristic: { type: 'string', description: 'time_characteristic: the time characteristic (e.g. "0CALMONTH").' },
              reference: { type: 'string', enum: [...TIME_REFERENCES], description: 'time_characteristic: the point of the period.' },
              shift: { type: 'number', description: 'time_characteristic: shift by this many periods.' },
              shift_variable: { type: 'string', description: 'time_characteristic: variable that supplies the shift, instead of shift.' },
              period_handling: { type: 'string', enum: [...PERIOD_HANDLING], description: 'time_characteristic: how a period is mapped to days.' },
            },
            required: ['kind'],
          },
          factors: { type: 'string', enum: [...FACTOR_DETERMINATION], description: 'Unit: where the conversion factors come from, in order (default T006).' },
          factors_infoobject: { type: 'string', description: 'Unit: the InfoObject with its own conversion factors, for the InfoObject-based modes.' },
          allow_initial_source_value: { type: 'boolean', description: 'Unit: allow an initial source unit.' },
          no_conversion_if_factors_not_found: { type: 'boolean', description: 'Unit: leave the value unconverted when no factor is found.' },
          package: { type: 'string', description: 'Package. Defaults to "$TMP".' },
          transport: { type: 'string', description: 'Transport request number. Required on systems with transport obligation.' },
        },
        required: ['kind', 'name', 'description'],
      },
    },
    {
      name: 'bw_get_planning_filter',
      description:
        'Read a planning filter — the selection a planning sequence step or an input template works on — or ' +
        'another reusable filter. Returns its provider, InfoArea, package, the restriction per characteristic (fixed values, ' +
        'ranges, exclusions) and the variables it uses with their type, processing and input settings. ' +
        'A sequence step names its filter (bw_get_planning_sequence).',
      inputSchema: {
        type: 'object',
        properties: {
          filter_name: {
            type: 'string',
            description: 'Technical name of the planning filter (e.g. "OBJECT_NAME").',
          },
          format: {
            type: 'string',
            enum: ['text', 'raw'],
            description: '"text" (default): readable summary. "raw": the unmodified XML.',
          },
        },
        required: ['filter_name'],
      },
    },
    {
      name: 'bw_create_planning_sequence',
      description:
        'Create a planning sequence with its steps in execution order: planning functions, each with the filter ' +
        'that selects its data, and input templates. Saved active. The InfoArea defaults to that of the aggregation ' +
        'level of the first step, the package to "$TMP".',
      inputSchema: {
        type: 'object',
        properties: {
          sequence_name: { type: 'string', description: 'Technical name of the new sequence (e.g. "OBJECT_NAME").' },
          description: { type: 'string', description: 'Description of the sequence.' },
          steps: {
            type: 'array',
            description: 'The steps in execution order. A planning_function step runs the function on the data the filter selects; an input_template step only opens that selection for manual input.',
            items: {
              type: 'object',
              properties: {
                type: { type: 'string', enum: ['planning_function', 'input_template'] },
                aggregation_level: { type: 'string', description: 'Aggregation level of the step (e.g. "OBJECT_NAME").' },
                planning_function: { type: 'string', description: 'planning_function steps: the planning function, defined on that level.' },
                filter: { type: 'string', description: 'Planning filter of the step (bw_create_planning_filter).' },
              },
              required: ['type', 'aggregation_level', 'filter'],
            },
          },
          info_area: { type: 'string', description: 'InfoArea. Defaults to that of the first aggregation level.' },
          package: { type: 'string', description: 'Package. Defaults to "$TMP".' },
          transport: { type: 'string', description: 'Transport request number. Required on systems with transport obligation.' },
        },
        required: ['sequence_name', 'description', 'steps'],
      },
    },
    {
      name: 'bw_update_planning_sequence',
      description:
        'Change a planning sequence: replace its steps with the list given, in that order, and/or change its ' +
        'description. To add, remove or move one step, read the sequence with bw_get_planning_sequence and pass ' +
        'the whole new list.',
      inputSchema: {
        type: 'object',
        properties: {
          sequence_name: { type: 'string', description: 'Technical name of the sequence (e.g. "OBJECT_NAME").' },
          steps: {
            type: 'array',
            description: 'The steps in execution order. A planning_function step runs the function on the data the filter selects; an input_template step only opens that selection for manual input.',
            items: {
              type: 'object',
              properties: {
                type: { type: 'string', enum: ['planning_function', 'input_template'] },
                aggregation_level: { type: 'string', description: 'Aggregation level of the step (e.g. "OBJECT_NAME").' },
                planning_function: { type: 'string', description: 'planning_function steps: the planning function, defined on that level.' },
                filter: { type: 'string', description: 'Planning filter of the step (bw_create_planning_filter).' },
              },
              required: ['type', 'aggregation_level', 'filter'],
            },
          },
          description: { type: 'string', description: 'New description.' },
          transport: { type: 'string', description: 'Transport request number. Required on systems with transport obligation.' },
        },
        required: ['sequence_name'],
      },
    },
    {
      name: 'bw_create_planning_filter',
      description:
        'Create a reusable filter with its restrictions in the same call: fixed values, ranges and exclusions per ' +
        'characteristic, and characteristic variables. On an aggregation level it is a planning filter — the ' +
        'selection a planning sequence step or an input template works on; on any InfoProvider (infoprovider) it is ' +
        'a filter the queries of that provider share (bw_update_query_filter, use_reusable_filter). A variable is ' +
        'embedded in the filter as the modeling tools do. Saved active; read it back with bw_get_planning_filter.',
      inputSchema: {
        type: 'object',
        properties: {
          filter_name: { type: 'string', description: 'Technical name of the new filter (e.g. "OBJECT_NAME").' },
          aggregation_level: { type: 'string', description: 'Aggregation level the filter is defined on (e.g. "OBJECT_NAME"). Either this or infoprovider.' },
          infoprovider: { type: 'string', description: 'InfoProvider the filter is defined on when it is not an aggregation level (e.g. "PROVIDER_NAME").' },
          description: { type: 'string', description: 'Description of the filter.' },
          operations: {
            type: 'array',
            description: 'Restrictions to set or remove, applied in order.',
            items: {
              type: 'object',
              properties: {
                action: { type: 'string', enum: ['set_values', 'set_variable', 'remove'] },
                infoobject: {
                  type: 'string',
                  description: 'Characteristic (e.g. "IOBJ_NAME"); on a CompositeProvider level the bare name is accepted as well as the prefixed one. For set_variable it defaults to the characteristic of the variable.',
                },
                values: {
                  type: 'array',
                  description: 'set_values: the values, each a single value or, with high, a range; exclude makes it an exclusion.',
                  items: {
                    type: 'object',
                    properties: {
                      value: { type: 'string' },
                      high: { type: 'string', description: 'Upper bound of a range.' },
                      exclude: { type: 'boolean' },
                      internal_value: { type: 'string', description: 'Internal format when it differs from value.' },
                      high_internal_value: { type: 'string' },
                    },
                    required: ['value'],
                  },
                },
                variable_name: { type: 'string', description: 'set_variable: the characteristic variable (e.g. "VAR_NAME").' },
              },
              required: ['action'],
            },
          },
          package: { type: 'string', description: 'Package. Defaults to "$TMP".' },
          transport: { type: 'string', description: 'Transport request number. Required on systems with transport obligation.' },
        },
        required: ['filter_name', 'description'],
      },
    },
    {
      name: 'bw_update_planning_filter',
      description:
        'Change a planning filter or another reusable filter: set the values or the variable of a characteristic ' +
        '(replacing its current restriction), remove a restriction, or change the description. Restrictions not ' +
        'named stay as they are. A change BW reports as an error is taken back, so the filter stays as it was.',
      inputSchema: {
        type: 'object',
        properties: {
          filter_name: { type: 'string', description: 'Technical name of the filter (e.g. "OBJECT_NAME").' },
          operations: {
            type: 'array',
            description: 'Restrictions to set or remove, applied in order.',
            items: {
              type: 'object',
              properties: {
                action: { type: 'string', enum: ['set_values', 'set_variable', 'remove'] },
                infoobject: {
                  type: 'string',
                  description: 'Characteristic (e.g. "IOBJ_NAME"); on a CompositeProvider level the bare name is accepted as well as the prefixed one. For set_variable it defaults to the characteristic of the variable.',
                },
                values: {
                  type: 'array',
                  description: 'set_values: the values, each a single value or, with high, a range; exclude makes it an exclusion.',
                  items: {
                    type: 'object',
                    properties: {
                      value: { type: 'string' },
                      high: { type: 'string', description: 'Upper bound of a range.' },
                      exclude: { type: 'boolean' },
                      internal_value: { type: 'string', description: 'Internal format when it differs from value.' },
                      high_internal_value: { type: 'string' },
                    },
                    required: ['value'],
                  },
                },
                variable_name: { type: 'string', description: 'set_variable: the characteristic variable (e.g. "VAR_NAME").' },
              },
              required: ['action'],
            },
          },
          description: { type: 'string', description: 'New description.' },
          transport: { type: 'string', description: 'Transport request number. Required on systems with transport obligation.' },
        },
        required: ['filter_name'],
      },
    },
    {
      name: 'bw_get_planning_properties',
      description:
        'Read the Planning Properties (TLOGO PLCR) of a plan-enabled InfoProvider (real-time aDSO or ' +
        'CompositeProvider). Returns the provider name, underlying provider resource and media type, ' +
        'InfoArea, package, status, and the general planning settings: key-date mode, maximum number ' +
        'of characteristic combinations, and the save strategy (planning sequence and delta-read flag). ' +
        'The PLCR shares its technical name with the InfoProvider it belongs to.',
      inputSchema: {
        type: 'object',
        properties: {
          plan_provider_name: {
            type: 'string',
            description: 'Technical name of the plan-enabled InfoProvider (e.g. "OBJECT_NAME"). ' +
              'The PLCR object shares this name.',
          },
          format: {
            type: 'string',
            enum: ['text', 'raw'],
            description: '"text" (default): readable summary. "raw": the unmodified XML.',
          },
        },
        required: ['plan_provider_name'],
      },
    },
    {
      name: 'bw_list_process_chain_runs',
      description:
        'List execution runs of one or all process chains from the process chain monitoring log. ' +
        'Each row represents one chain run with overall status, runtime deviation, start/end timestamps, and duration. ' +
        'Optionally filter by chain technical name, start date range, and status code. ' +
        'Returns the log_id of each run — pass chain_id + log_id into bw_get_process_chain_run_detail for step-level details. ' +
        'Ordered by start time descending. Default limit 20 runs.',
      inputSchema: {
        type: 'object',
        properties: {
          chain_name: {
            type: 'string',
            description: 'Optional process chain technical name to restrict to runs of a single chain (e.g. "CHAIN_NAME"). Omit for system-wide results.',
          },
          date_from: {
            type: 'string',
            description: 'Optional lower bound for run start date (ISO format, e.g. "YYYY-MM-DD" or "YYYY-MM-DDTHH:MM:SS"). Maps to startDate ge datetime filter.',
          },
          date_to: {
            type: 'string',
            description: 'Optional upper bound for run start date (ISO format). Maps to startDate le datetime filter.',
          },
          status: {
            type: 'string',
            description: 'Optional status code filter (e.g. as returned by the status field of previous runs). Resolves to eq filter on the status field.',
          },
          limit: {
            type: 'number',
            description: 'Maximum number of runs to return (default 20).',
          },
        },
        required: [],
      },
    },
    {
      name: 'bw_get_process_chain_run_detail',
      description:
        'Read the execution detail of one process chain run — all process steps with type, variant, status, ' +
        'timestamps, and parent/child relationships (predecessor graph edges), plus the full message log. ' +
        'chain_id and log_id come from bw_list_process_chain_runs or bw_list_process_chain_last_status output. ' +
        'Use this to diagnose a failed run. Errors come with their message number and long text ' +
        '(diagnosis, system response, procedure). For every failed step the step log is read as well: ' +
        'each error with its message variables and, for a runtime error in a routine, the class, ' +
        'method and line it was raised at — the actual cause when a transformation caught the error ' +
        'and left no short dump.',
      inputSchema: {
        type: 'object',
        properties: {
          chain_id: {
            type: 'string',
            description: 'Process chain technical name (e.g. "CHAIN_NAME").',
          },
          log_id: {
            type: 'string',
            description: 'Run log ID from bw_list_process_chain_runs or bw_list_process_chain_last_status (logId field).',
          },
          include_warnings: {
            type: 'boolean',
            description: 'Also show long text, variables and program location for warnings, not only for errors (default false).',
          },
        },
        required: ['chain_id', 'log_id'],
      },
    },
    {
      name: 'bw_list_process_chain_last_status',
      description:
        'Read the latest execution status and scheduling state for every process chain in the system — ' +
        'one row per chain. Includes last run status, runtime deviation, scheduling status, next scheduled start, ' +
        'and the log_id of the most recent run (pass into bw_get_process_chain_run_detail to drill down). ' +
        'Chains that have never run appear here too. ' +
        'Optionally filter to chains whose last run has a specific status or whose last start date falls in a range.',
      inputSchema: {
        type: 'object',
        properties: {
          status: {
            type: 'string',
            description: 'Optional filter on last run status code. Returns only chains whose most recent run matches this status.',
          },
          last_start_from: {
            type: 'string',
            description: 'Optional lower bound for last run start date (ISO format, e.g. "YYYY-MM-DD"). Maps to lastStartDate ge datetime filter.',
          },
          last_start_to: {
            type: 'string',
            description: 'Optional upper bound for last run start date (ISO format). Maps to lastStartDate le datetime filter.',
          },
          limit: {
            type: 'number',
            description: 'Optional maximum number of chains to return. Omit to return all.',
          },
        },
        required: [],
      },
    },
    {
      name: 'bw_create_process_chain',
      description:
        'Create a Process Chain (RSPC) via the BW/4HANA Cockpit REST API. ' +
        'Builds the chain model from a list of steps and edges, creates it with a trigger-only skeleton, ' +
        'then updates it with the full model in a single operation. Optionally activates after creation. ' +
        'The TRIGGER (Start) node is implicit (node index 0) and must not be listed in steps. ' +
        'DTP_LOAD and generic referenced steps use bIsReference=true; ADSOACT and ADSOREM use inline variants. ' +
        'Collectors (AND, OR, XOR) require no extra fields beyond their type. ' +
        'Edge status defaults: neutral for edges whose source is TRIGGER or a collector; positive for all others. ' +
        'For two-step DTP loading always use bw_create_dtp first; this tool builds the process chain around existing DTPs. ' +
        'Supported step types: DTP_LOAD (DTP load), ADSOACT (DSO data activation), ADSOREM (DSO request cleanup), ABAP (execute an ABAP program, optionally with an SE38 selection variant), CHAIN (start a local sub-chain, verified), DECISION (branch on a decision variant, requires the variant field), and collectors AND / OR / XOR; the start trigger is implicit. ' +
        'A generic referenced-step path (any process type string plus an object name, bIsReference=true) is available and verified for DTP_LOAD and CHAIN; for other types it may work but is untested. ' +
        'Other inline-configuration process types (for example OS command, attribute change run) are not supported in this version. ' +
        'Edges support on-success (positive) and unconditional (neutral) links; on-error (negative) links are accepted in the schema but not emitted by default. ' +
        'DECISION branch edges: set sub_status to the branch EVENTNO ("01"=THEN/JA, "02"=ELSE/NEIN) — such edges are always positive. Create the referenced decision variant first with bw_create_decision_variant. ' +
        'To start the chain on an event instead of immediately, pass trigger_event (start type "E").',
      inputSchema: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: 'Process chain technical name, uppercase, max 30 characters (e.g. "CHAIN_NAME").',
          },
          infoarea: {
            type: 'string',
            description: 'InfoArea to file the chain under (e.g. "AREA_NAME").',
          },
          description: {
            type: 'string',
            description: 'Short description / label for the process chain.',
          },
          steps: {
            type: 'array',
            description:
              'Ordered list of steps. The TRIGGER (Start) node is implicit at index 0 — do not include it here. ' +
              'Each step has a caller-chosen id used for edge wiring. ' +
              'Step types: DTP_LOAD (requires dtp field), ADSOACT (requires datastores array), ADSOREM (requires remDatastores array), ' +
              'ABAP (requires program field, optional program_variant), ' +
              'CHAIN (requires object = sub-chain name), DECISION (requires variant = decision variant name), AND / OR / XOR (collector, no extra fields), or any other BW process type (requires object field).',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', description: 'Caller-chosen identifier used to reference this step in edges (e.g. "step1").' },
                type: {
                  type: 'string',
                  description: 'Process type: "DTP_LOAD", "ADSOACT", "ADSOREM", "ABAP", "CHAIN", "DECISION", "AND", "OR", "XOR", or any BW process type string.',
                },
                dtp: { type: 'string', description: 'DTP technical name. Required when type is "DTP_LOAD" (e.g. "DTP_...").' },
                variant: { type: 'string', description: 'Decision variant technical name to reference. Required when type is "DECISION". Create it first with bw_create_decision_variant.' },
                description: { type: 'string', description: 'Step display description (used for DTP_LOAD, CHAIN, DECISION, and generic referenced steps).' },
                datastores: {
                  type: 'array',
                  items: { type: 'string' },
                  description: 'List of aDSO technical names to activate. Required when type is "ADSOACT".',
                },
                requestsSequential: {
                  type: 'boolean',
                  description: 'ADSOACT only. Activate requests sequentially (NOCONDENSE). Default false.',
                },
                errorOnNonActivation: {
                  type: 'boolean',
                  description: 'ADSOACT only. Error on non-activation of loaded requests (NOREQACTWARN). Default false.',
                },
                remDatastores: {
                  type: 'array',
                  description: 'Required when type is "ADSOREM" (DSO request cleanup). One entry per aDSO whose requests to clean up, each with its own cleanup action and request selection.',
                  items: {
                    type: 'object',
                    properties: {
                      datastore: { type: 'string', description: 'aDSO technical name (e.g. "ADSO_NAME").' },
                      action: { type: 'string', description: 'Cleanup action code from the cockpit "Bereinigungsaktion" dropdown (single character). Observed: "A" = activate requests, "C" = remove old requests from the change log. The valid action depends on the aDSO type; an unsuitable action is rejected at activation.' },
                      allRequests: { type: 'boolean', description: 'Clean up all requests (ALL_REQUESTS). When true, the count/age selectors are ignored. Default false.' },
                      numberRequests: { type: 'number', description: 'Keep the last N requests (NUMBER_REQUESTS); older ones are removed. Default 0.' },
                      numberDays: { type: 'number', description: 'Remove requests older than N days (NUMBER_DAYS). Default 0.' },
                      packageSize: { type: 'number', description: 'Processing package size (PACKAGE_SIZE); 0 = server default.' },
                    },
                  },
                },
                program: {
                  type: 'string',
                  description: 'ABAP program / report to execute (e.g. "REPORT_NAME"). Required when type is "ABAP". The call is stored as an inline variant in the chain — no separate variant object is created.',
                },
                program_variant: {
                  type: 'string',
                  description: 'ABAP only. Optional ABAP report (SE38) selection variant name (e.g. "VARIANT_NAME"). Note this is a report variant, not the DECISION variant field above.',
                },
                program_package: {
                  type: 'string',
                  description: 'ABAP only. Optional package of the report (cosmetic value-help enrichment; the server re-derives it when omitted).',
                },
                program_description: {
                  type: 'string',
                  description: 'ABAP only. Optional report description (cosmetic).',
                },
                variant_description: {
                  type: 'string',
                  description: 'ABAP only. Optional report-variant description (cosmetic).',
                },
                synchronous: {
                  type: 'boolean',
                  description: 'ABAP only. Call mode. true (default) runs the program synchronously (X_SYNCHRON). Only the default is verified.',
                },
                local: {
                  type: 'boolean',
                  description: 'ABAP only. Call location. true (default) runs the program on this system (X_LOCAL). Only the default is verified.',
                },
                object: {
                  type: 'string',
                  description: 'Technical name of the referenced BW object. Required for CHAIN (sub-chain name) and other generic referenced step types (any type other than DTP_LOAD, ADSOACT, ADSOREM, ABAP, AND, OR, XOR).',
                },
              },
              required: ['id', 'type'],
            },
          },
          edges: {
            type: 'array',
            description:
              'Directed edges connecting steps. Use the step id or the literal "TRIGGER" for the start node. ' +
              'Status defaults: "neutral" when the source is "TRIGGER" or a collector (AND/OR/XOR); "positive" otherwise. ' +
              'For a branch edge out of a DECISION node, set sub_status to the branch EVENTNO ("01"/"02"); such edges are forced to "positive".',
            items: {
              type: 'object',
              properties: {
                from: { type: 'string', description: 'Source step id or "TRIGGER".' },
                to: { type: 'string', description: 'Target step id or "TRIGGER".' },
                status: {
                  type: 'string',
                  enum: ['neutral', 'positive', 'negative'],
                  description: 'Edge condition. Omit to use the default (see above).',
                },
                sub_status: {
                  type: 'string',
                  description: 'Branch condition (DECISION out-edges only): the branch EVENTNO, e.g. "01" (THEN/JA) or "02" (ELSE/NEIN). Defaults to "00" (normal edge).',
                },
              },
              required: ['from', 'to'],
            },
          },
          trigger_event: {
            type: 'object',
            description:
              'Optional event start-condition for the trigger (start type "E"). Omit for the default immediate start (start type "I").',
            properties: {
              event_id: { type: 'string', description: 'Event id, e.g. "SAP_TEST".' },
              event_parameter: { type: 'string', description: 'Event parameter. Defaults to the chain name when omitted.' },
              event_type: { type: 'string', description: 'Event type. Defaults to "OtherEvent".' },
              only_once: { type: 'boolean', description: 'Start only once. Default false.' },
            },
            required: ['event_id'],
          },
          activate: {
            type: 'boolean',
            description: 'If true, activate the chain immediately after creation. Default false.',
          },
          package: {
            type: 'string',
            description: 'Development package (default "$TMP").',
          },
          transport_request: {
            type: 'string',
            description: 'Transport request for a transportable package. Required unless exactly one changeable request is available.',
          },
        },
        required: ['name', 'infoarea', 'description', 'steps', 'edges'],
      },
    },
    {
      name: 'bw_update_process_chain',
      description:
        'Replace the step model (nodes and edges) of an existing Process Chain (RSPC) via the BW/4HANA Cockpit REST API. ' +
        'Reads the current chain to obtain the ETag and preserve the existing trigger node (with its scheduling configuration) ' +
        'and the current header. Replaces only the steps and edges; the trigger is always preserved as-is. ' +
        'Optionally overrides description and infoarea in the header. ' +
        'Optionally activates after the update. ' +
        'A 412 on the PUT means the ETag was stale (chain modified between read and write); the error reports this explicitly. ' +
        'Use bw_create_process_chain to create a new chain; use this tool to update an existing one. ' +
        'This tool REPLACES the whole step model, so every step that should survive must be listed — a step left out is deleted. ' +
        'For a small change to a big chain prefer the targeted tools (bw_append_process_chain_dtp, bw_add_process_chain_program, bw_add_process_chain_decision, bw_add_process_chain_plswitch, bw_add_process_chain_edge, bw_remove_process_chain_edge, bw_remove_process_chain_step), which edit the server\'s own model in place and cannot drop a step they do not model. ' +
        'Planning mode switch steps cannot be listed here and are dropped by the replace; to add a DECISION step to a chain that has them use bw_add_process_chain_decision. ' +
        'Supported step types: DTP_LOAD (DTP load), ADSOACT (DSO data activation), ADSOREM (DSO request cleanup), ABAP (execute an ABAP program, optionally with an SE38 selection variant), CHAIN (start a local sub-chain, verified), DECISION (branch on a decision variant, requires the variant field), and collectors AND / OR / XOR; the start trigger is implicit. ' +
        'A generic referenced-step path (any process type string plus an object name, bIsReference=true) is available and verified for DTP_LOAD and CHAIN; for other types it may work but is untested. ' +
        'Other inline-configuration process types (for example OS command, attribute change run) are not supported in this version — a chain containing one cannot be rewritten with this tool without losing that step. ' +
        'Edges support on-success (positive) and unconditional (neutral) links; on-error (negative) links are accepted in the schema but not emitted by default. ' +
        'DECISION branch edges: set sub_status to the branch EVENTNO ("01"/"02"); such edges are always positive. ' +
        'The trigger is preserved as-is unless trigger_event is passed (which sets an event start-condition); an existing event start-condition is preserved across updates.',
      inputSchema: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: 'Process chain technical name (e.g. "CHAIN_NAME"). Case-insensitive.',
          },
          description: {
            type: 'string',
            description: 'Optional new description. If omitted, the existing chain description is kept.',
          },
          infoarea: {
            type: 'string',
            description: 'Optional new InfoArea. If omitted, the existing InfoArea is kept.',
          },
          steps: {
            type: 'array',
            description:
              'Complete replacement step list. The TRIGGER (Start) node is implicit at index 0 — do not include it here. ' +
              'Same shape as in bw_create_process_chain.',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', description: 'Caller-chosen identifier used to reference this step in edges.' },
                type: {
                  type: 'string',
                  description: 'Process type: "DTP_LOAD", "ADSOACT", "ADSOREM", "ABAP", "CHAIN", "DECISION", "AND", "OR", "XOR", or any BW process type string.',
                },
                dtp: { type: 'string', description: 'DTP technical name. Required when type is "DTP_LOAD".' },
                variant: { type: 'string', description: 'Decision variant technical name to reference. Required when type is "DECISION".' },
                description: { type: 'string', description: 'Step display description (DTP_LOAD, CHAIN, DECISION, and generic referenced steps).' },
                datastores: {
                  type: 'array',
                  items: { type: 'string' },
                  description: 'aDSO technical names to activate. Required when type is "ADSOACT".',
                },
                requestsSequential: {
                  type: 'boolean',
                  description: 'ADSOACT only. Activate requests sequentially (NOCONDENSE). Default false.',
                },
                errorOnNonActivation: {
                  type: 'boolean',
                  description: 'ADSOACT only. Error on non-activation of loaded requests (NOREQACTWARN). Default false.',
                },
                remDatastores: {
                  type: 'array',
                  description: 'Required when type is "ADSOREM" (DSO request cleanup). One entry per aDSO whose requests to clean up, each with its own cleanup action and request selection.',
                  items: {
                    type: 'object',
                    properties: {
                      datastore: { type: 'string', description: 'aDSO technical name (e.g. "ADSO_NAME").' },
                      action: { type: 'string', description: 'Cleanup action code from the cockpit "Bereinigungsaktion" dropdown (single character). Observed: "A" = activate requests, "C" = remove old requests from the change log. The valid action depends on the aDSO type; an unsuitable action is rejected at activation.' },
                      allRequests: { type: 'boolean', description: 'Clean up all requests (ALL_REQUESTS). When true, the count/age selectors are ignored. Default false.' },
                      numberRequests: { type: 'number', description: 'Keep the last N requests (NUMBER_REQUESTS); older ones are removed. Default 0.' },
                      numberDays: { type: 'number', description: 'Remove requests older than N days (NUMBER_DAYS). Default 0.' },
                      packageSize: { type: 'number', description: 'Processing package size (PACKAGE_SIZE); 0 = server default.' },
                    },
                  },
                },
                program: {
                  type: 'string',
                  description: 'ABAP program / report to execute (e.g. "REPORT_NAME"). Required when type is "ABAP". The call is stored as an inline variant in the chain — no separate variant object is created. Re-specify every existing ABAP step here, otherwise the replacement drops it; read the current program and report variant from bw_get_process_chain.',
                },
                program_variant: {
                  type: 'string',
                  description: 'ABAP only. Optional ABAP report (SE38) selection variant name (e.g. "VARIANT_NAME"). Note this is a report variant, not the DECISION variant field above. Omitting it on an existing step silently drops the step\'s selection variant.',
                },
                program_package: {
                  type: 'string',
                  description: 'ABAP only. Optional package of the report (cosmetic value-help enrichment; the server re-derives it when omitted).',
                },
                program_description: {
                  type: 'string',
                  description: 'ABAP only. Optional report description (cosmetic).',
                },
                variant_description: {
                  type: 'string',
                  description: 'ABAP only. Optional report-variant description (cosmetic).',
                },
                synchronous: {
                  type: 'boolean',
                  description: 'ABAP only. Call mode. true (default) runs the program synchronously (X_SYNCHRON). Only the default is verified.',
                },
                local: {
                  type: 'boolean',
                  description: 'ABAP only. Call location. true (default) runs the program on this system (X_LOCAL). Only the default is verified.',
                },
                object: {
                  type: 'string',
                  description: 'Technical name of the referenced BW object. Required for generic referenced step types.',
                },
              },
              required: ['id', 'type'],
            },
          },
          edges: {
            type: 'array',
            description:
              'Complete replacement edge list. Use the step id or the literal "TRIGGER" for the start node. ' +
              'Status defaults: "neutral" when the source is "TRIGGER" or a collector (AND/OR/XOR); "positive" otherwise. ' +
              'For a branch edge out of a DECISION node, set sub_status to the branch EVENTNO ("01"/"02"); such edges are forced to "positive".',
            items: {
              type: 'object',
              properties: {
                from: { type: 'string', description: 'Source step id or "TRIGGER".' },
                to: { type: 'string', description: 'Target step id or "TRIGGER".' },
                status: {
                  type: 'string',
                  enum: ['neutral', 'positive', 'negative'],
                  description: 'Edge condition. Omit to use the default.',
                },
                sub_status: {
                  type: 'string',
                  description: 'Branch condition (DECISION out-edges only): the branch EVENTNO, e.g. "01" (THEN/JA) or "02" (ELSE/NEIN). Defaults to "00" (normal edge).',
                },
              },
              required: ['from', 'to'],
            },
          },
          trigger_event: {
            type: 'object',
            description:
              'Optional event start-condition for the trigger (start type "E"). When omitted, an existing event start-condition is preserved and a non-event trigger stays immediate.',
            properties: {
              event_id: { type: 'string', description: 'Event id, e.g. "SAP_TEST".' },
              event_parameter: { type: 'string', description: 'Event parameter. Defaults to the chain name when omitted.' },
              event_type: { type: 'string', description: 'Event type. Defaults to "OtherEvent".' },
              only_once: { type: 'boolean', description: 'Start only once. Default false.' },
            },
            required: ['event_id'],
          },
          activate: {
            type: 'boolean',
            description: 'If true, activate the chain immediately after the update. Default false.',
          },
          transport_request: {
            type: 'string',
            description:
              'Optional transport request to record the change into. Only relevant when the chain is in a transportable package (not $TMP). ' +
              'If the chain is transportable and exactly one request is available, it is chosen automatically; pass this to disambiguate when several are available. ' +
              'Ignored for $TMP (local) chains.',
          },
        },
        required: ['name', 'steps', 'edges'],
      },
    },
    {
      name: 'bw_activate_process_chain',
      description:
        'Activate an existing Process Chain (RSPC) via the BW/4HANA Cockpit REST API. ' +
        'Use this after bw_create_process_chain (with activate=false) or to re-activate a modified chain. ' +
        'Returns the top-level activation message, severity, and full log entries. ' +
        'Surfaces any log entries with severity "error" in a dedicated errors field.',
      inputSchema: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: 'Process chain technical name (e.g. "CHAIN_NAME"). Case-insensitive.',
          },
        },
        required: ['name'],
      },
    },
    {
      name: 'bw_start_process_chain',
      description:
        'Start a process chain once, now, as the BW/4HANA Cockpit does with "Execute" (asynchronous): ' +
        'the run goes to the background under the technical user of the chain, independent of its start condition, ' +
        'and its scheduling is left unchanged. The chain must be active. ' +
        'Returns the log ID of the run, its status and the messages of the steps reached so far. ' +
        'With wait_seconds the tool waits for the run to finish, checking every 5 seconds; otherwise it answers right after the start. ' +
        'Follow the run with bw_get_process_chain_run_detail (chain_id + the returned log_id) for step-level details and error long texts.',
      inputSchema: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: 'Process chain technical name (e.g. "CHAIN_NAME"). Case-insensitive.',
          },
          wait_seconds: {
            type: 'number',
            description: `Wait up to this many seconds for the run to end before answering (0 = answer right after the start, the default; at most ${MAX_WAIT_SECONDS}).`,
          },
        },
        required: ['name'],
      },
    },
    {
      name: 'bw_restart_process_chain_step',
      description:
        'Repeat a failed or canceled step of a process chain run, as the process chain monitor does with "Repeat": ' +
        'the step runs again as a new instance within the same run (step number n-2, n-3, …), and the chain continues ' +
        'from there along its success links. Use it after the cause of the failure is removed (a lock released, data ' +
        'corrected), instead of starting the whole chain again. Without process_id the single failed or canceled step ' +
        'of the run is repeated; with several, name one. Steps that finished, are running or never ran are refused. ' +
        'The result names the new instance; follow the run with bw_get_process_chain_run_detail.',
      inputSchema: {
        type: 'object',
        properties: {
          chain_id: {
            type: 'string',
            description: 'Process chain technical name (e.g. "CHAIN_NAME").',
          },
          log_id: {
            type: 'string',
            description: 'Log ID of the run, from bw_list_process_chain_runs or bw_list_process_chain_last_status.',
          },
          process_id: {
            type: 'string',
            description: 'Step number as bw_get_process_chain_run_detail shows it (e.g. "8-1"). Optional when the run has exactly one failed or canceled step.',
          },
        },
        required: ['chain_id', 'log_id'],
      },
    },
    {
      name: 'bw_create_decision_variant',
      description:
        'Create a DECISION process variant (a standalone TLOGO object) for use as a branch/decision step in a Process Chain, via the BW/4HANA Cockpit REST API. ' +
        'The variant holds two branches indexed by position: THEN/first (EVENTNO "01" by default, label "JA") and ELSE/second (EVENTNO "02", label "NEIN"). ' +
        'The formula is the branch condition (e.g. "GET_SEGMENT( ) = \' 3\'"); it is evaluated for the THEN branch, the ELSE branch is its complement. ' +
        'The variant is created AND activated (activation is mandatory — an inactive variant is not selectable in the chain variant picker). ' +
        'After creation, reference the variant from a DECISION step in bw_create_process_chain / bw_update_process_chain (variant=<this name>), and branch its out-edges with sub_status "01"/"02". ' +
        'Package/transport: $TMP is fine for visibility and picker selection; pass a transportable package (NOT $TMP) only if you need to transport the variant. ' +
        'For a transportable package a transport_request is used (auto-selected when exactly one changeable request is available; pass it to disambiguate). ' +
        'The result reports the package read back from the system after the create (packageVerified), and a packageWarning when it differs from the requested one.',
      inputSchema: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: 'Decision variant technical name, uppercase (e.g. "VARIANT_NAME"). This is the name a chain DECISION step references.',
          },
          description: {
            type: 'string',
            description: 'Variant description / label.',
          },
          formula: {
            type: 'string',
            description: 'Branch condition formula (BW decision formula syntax), e.g. "GET_SEGMENT( ) = \' 3\'".',
          },
          package: {
            type: 'string',
            description: 'Target package. Defaults to $TMP, which is fine for visibility/picker selection. Pass a transportable package only if the variant must be transportable.',
          },
          transport_request: {
            type: 'string',
            description: 'Transport request to record the new variant into. Used only for a transportable package (auto-selected when exactly one changeable request is available; pass to disambiguate).',
          },
          then_label: {
            type: 'string',
            description: 'Label of the THEN/first branch. Default "JA".',
          },
          else_label: {
            type: 'string',
            description: 'Label of the ELSE/second branch. Default "NEIN".',
          },
          then_event_no: {
            type: 'string',
            description: 'EVENTNO of the THEN branch (referenced by chain branch edges via sub_status). Default "01".',
          },
          else_event_no: {
            type: 'string',
            description: 'EVENTNO of the ELSE branch. Default "02".',
          },
        },
        required: ['name', 'description', 'formula'],
      },
    },
    {
      name: 'bw_add_process_chain_error_links',
      description:
        'Add on-error (negative) links to an existing Process Chain (RSPC) by mirroring the existing ' +
        'on-success (positive) out-edges of its DTP load steps, via the BW/4HANA Cockpit REST API. ' +
        'In-place edit: reads the current model, appends the negative edges (skipping any that already exist), and PUTs it back. ' +
        'Optionally activates afterwards. ' +
        'Use dtps to restrict to specific steps; omit it to apply to every DTP load step. ' +
        'A 412 on the PUT means the ETag was stale (chain modified between read and write); the error reports this explicitly.',
      inputSchema: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: 'Process chain technical name (e.g. "CHAIN_NAME"). Case-insensitive.',
          },
          dtps: {
            type: 'array',
            items: { type: 'string' },
            description:
              'Optional. Restrict to these steps. Each entry is matched against a step\'s DTP name (exact) ' +
              'or as a substring of its step description (which contains the target object name). ' +
              'Omit to apply to all DTP load steps.',
          },
          activate: {
            type: 'boolean',
            description: 'If true, activate the chain immediately after the edit. Default false.',
          },
          transport_request: {
            type: 'string',
            description:
              'Optional transport request to record the change into. Only relevant when the chain is in a transportable package (not $TMP). ' +
              'If the chain is transportable and exactly one request is available, it is chosen automatically; pass this to disambiguate when several are available. ' +
              'Ignored for $TMP (local) chains.',
          },
        },
        required: ['name'],
      },
    },
    {
      name: 'bw_swap_process_chain_dtp',
      description:
        'Swap one DTP load variant for another in an existing Process Chain (RSPC), via the BW/4HANA Cockpit REST API. ' +
        'In-place edit: reads the current model, replaces the matching DTP_LOAD node\'s variant, and PUTs it back — ' +
        'edges and all other nodes are preserved unchanged. Prefer this over bw_update_process_chain for a single-variant swap, ' +
        'since it does not require re-specifying the whole chain. ' +
        'Optionally activates afterwards. ' +
        'A 412 on the PUT means the ETag was stale (chain modified between read and write); the error reports this explicitly.',
      inputSchema: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: 'Process chain technical name (e.g. "CHAIN_NAME"). Case-insensitive.',
          },
          old_dtp: {
            type: 'string',
            description: 'DTP variant name currently in the chain (e.g. "DTP_NAME_OLD").',
          },
          new_dtp: {
            type: 'string',
            description: 'DTP variant name to set instead (e.g. "DTP_NAME_NEW").',
          },
          refresh_description: {
            type: 'boolean',
            description: 'If true (default), pull the new variant\'s step description from its metadata. Cosmetic; the existing description is kept if metadata is unavailable.',
          },
          activate: {
            type: 'boolean',
            description: 'If true, activate the chain immediately after the edit. Default false.',
          },
          transport_request: {
            type: 'string',
            description:
              'Optional transport request to record the change into. Only relevant when the chain is in a transportable package (not $TMP). ' +
              'If the chain is transportable and exactly one request is available, it is chosen automatically; pass this to disambiguate when several are available. ' +
              'Ignored for $TMP (local) chains.',
          },
        },
        required: ['name', 'old_dtp', 'new_dtp'],
      },
    },
    {
      name: 'bw_append_process_chain_dtp',
      description:
        'Add one DTP load step (optionally followed by its own DSO activation step) to an existing Process Chain (RSPC), ' +
        'via the BW/4HANA Cockpit REST API. In-place edit: reads the current model, inserts the node(s)/edge(s)/inline variant, ' +
        'and PUTs it back — the caller does not supply the full model. ' +
        'Positioning: pass "before" to place the block IN SERIES ahead of an existing step (the target\'s incoming edges are rerouted into the block, then the block links to the target), or "after" to place it in series between a step and its successors. ' +
        'With neither, the block is only APPENDED behind the strand end closest to the trigger (or behind "predecessor") — the target keeps its existing successors, so the block ends up running in PARALLEL to them, not ahead of them. Use before/after whenever the new step must complete before an existing one starts. ' +
        'When adsoact is given, the whole DTP → activation block is placed as one unit. ' +
        'edge_mode defaults to "both", which adds an on-success AND an on-error edge per link ("always continue" — the successor runs even after a failed load). Pass "success_only" for an on-success edge only, which is what a chain whose existing DTP steps have no error edge expects. ' +
        'Idempotent: if the DTP is already a node in the chain, it is skipped without writing. ' +
        'Optionally activates afterwards and then verifies that no collector was inserted and no extra strand appeared. ' +
        'A 412 on the PUT means the ETag was stale (chain modified between read and write); the error reports this explicitly.',
      inputSchema: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: 'Process chain technical name (e.g. "CHAIN_NAME"). Case-insensitive.',
          },
          dtp: {
            type: 'string',
            description: 'DTP variant name to append (e.g. "DTP_NAME").',
          },
          adsoact: {
            type: 'string',
            description: 'Optional aDSO name (e.g. "ADSO_NAME"). When given, an ADSOACT step activating this aDSO is added right after the DTP (per-DTP activation) and the two form one block that is placed together.',
          },
          before: {
            type: 'string',
            description:
              'Insert the block IN SERIES BEFORE this node: the target\'s incoming edges are rerouted into the block, then the block links to the target. ' +
              'Node reference — see the note below. Mutually exclusive with "after".',
          },
          after: {
            type: 'string',
            description:
              'Insert the block IN SERIES AFTER this node — it runs between the target and its former successors. Mutually exclusive with "before".',
          },
          predecessor: {
            type: 'string',
            description:
              'Used only when neither before nor after is given. Node to APPEND behind, or the literal "strand_end_auto" (default = terminal node closest to the trigger, ties → first). ' +
              'An append leaves the target\'s existing successors untouched, so the new block runs in parallel to them — pass before/after instead when it must run in sequence. ' +
              'Node reference forms (same for before / after / predecessor): a DTP or process-variant name; an aDSO held by an ADSOACT/ADSOREM node; the program of an ABAP step, or "PROGRAM/VARIANT"; a planning mode switch as "PLSWITCHL/ADSO_NAME" or "PLSWITCHP/ADSO_NAME"; "TRIGGER" or a collector type ("AND"/"OR"); or "#<index>" using the step numbers printed by bw_get_process_chain. An ambiguous name is rejected with the candidates listed — use "#<index>" then.',
          },
          edge_mode: {
            type: 'string',
            enum: ['both', 'success_only'],
            description:
              '"both" (default): add an on-success AND an on-error edge per link, so the successor runs even after a failed load ("always continue"). ' +
              '"success_only": add only the on-success edge. Match whatever the chain\'s existing steps use — the default adds an error edge that a success-only chain does not have.',
          },
          activate: {
            type: 'boolean',
            description: 'If true, activate the chain immediately after the edit. Default false.',
          },
          transport_request: {
            type: 'string',
            description:
              'Optional transport request to record the change into. Only relevant when the chain is in a transportable package (not $TMP). ' +
              'If the chain is transportable and exactly one request is available, it is chosen automatically; pass this to disambiguate when several are available. ' +
              'Ignored for $TMP (local) chains.',
          },
        },
        required: ['name', 'dtp'],
      },
    },
    {
      name: 'bw_add_process_chain_program',
      description:
        'Add an "Execute ABAP Program" step (RSPC process type ABAP, "Programm ausführen") to an existing Process Chain (RSPC), via the BW/4HANA Cockpit REST API. ' +
        'Runs an ABAP report, optionally with a named SE38 selection variant. ' +
        'In-place edit: reads the current model, inserts the node + its INLINE process variant (the program call is stored inline in the chain — there is no separate variant object), and PUTs it back. ' +
        'Positioning: pass "before" to run the program ahead of an existing step (the target\'s incoming edges are rerouted through the new step, e.g. Start → PROGRAM → DTP); pass "after" to run it between a step and its successors; pass neither (optionally with predecessor) to append behind the strand end closest to the trigger. ' +
        'edge_mode "both" (default) adds an on-success and an on-error edge per new link; "success_only" adds only the on-success edge. ' +
        'Idempotent: if an ABAP step already calls the same program (and variant), it is skipped without writing. ' +
        'Only the synchronous/local/program call configuration is verified; keep the defaults. ' +
        'A 412 on the PUT means the ETag was stale (chain modified between read and write); the error reports this explicitly.',
      inputSchema: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: 'Process chain technical name (e.g. "CHAIN_NAME"). Case-insensitive.',
          },
          program: {
            type: 'string',
            description: 'ABAP program / report to execute (e.g. "REPORT_NAME").',
          },
          variant: {
            type: 'string',
            description: 'Optional ABAP report (SE38) selection variant name (e.g. "VARIANT_NAME"). Omit to run the report without a variant.',
          },
          description: {
            type: 'string',
            description: 'Optional step description (cosmetic).',
          },
          before: {
            type: 'string',
            description:
              'Insert the program step BEFORE this node (its DTP/variant name, or an aDSO held by an ADSOACT node). ' +
              'The target\'s incoming edges are rerouted through the new step. Mutually exclusive with "after".',
          },
          after: {
            type: 'string',
            description:
              'Insert the program step AFTER this node — it runs between the target and its former successors. Mutually exclusive with "before".',
          },
          predecessor: {
            type: 'string',
            description:
              'Used only when neither before nor after is given. Node to append behind (a DTP/variant name, an aDSO held by an ADSOACT node) or the literal "strand_end_auto" (default = terminal node closest to the trigger).',
          },
          edge_mode: {
            type: 'string',
            enum: ['both', 'success_only'],
            description: '"both" (default): add an on-success and an on-error edge per new link. "success_only": add only the on-success edge.',
          },
          program_package: {
            type: 'string',
            description: 'Optional package of the report (cosmetic value-help enrichment; the server re-derives it when omitted).',
          },
          program_description: {
            type: 'string',
            description: 'Optional report description (cosmetic).',
          },
          variant_description: {
            type: 'string',
            description: 'Optional variant description (cosmetic).',
          },
          synchronous: {
            type: 'boolean',
            description: 'Call mode. true (default) runs the program synchronously (X_SYNCHRON). Only the default is verified.',
          },
          local: {
            type: 'boolean',
            description: 'Call location. true (default) runs the program on this system (X_LOCAL). Only the default is verified.',
          },
          activate: {
            type: 'boolean',
            description: 'If true, activate the chain immediately after the edit. Default false.',
          },
          transport_request: {
            type: 'string',
            description:
              'Optional transport request to record the change into. Only relevant when the chain is in a transportable package (not $TMP). ' +
              'If the chain is transportable and exactly one request is available, it is chosen automatically; pass this to disambiguate when several are available. ' +
              'Ignored for $TMP (local) chains.',
          },
        },
        required: ['name', 'program'],
      },
    },
    {
      name: 'bw_add_process_chain_decision',
      description:
        'Add a DECISION step (branch on a decision variant) to an existing Process Chain (RSPC), via the BW/4HANA Cockpit REST API. ' +
        'In-place edit: reads the current model, adds the node and its edges, and PUTs it back, so every other step of the chain stays as it is — including step types bw_update_process_chain cannot list, such as planning mode switches. ' +
        'The step references an existing, active decision variant; create it first with bw_create_decision_variant. The branch conditions (EVENTNO) are read from the variant. ' +
        'A decision has no plain successor, only branches, and the chain check refuses a branch that leads nowhere. The existing strand continues on one branch (continue_on, default "then"); the other branch leads to the existing step named in other_branch_to. ' +
        'To branch to a step that does not exist yet, add that step first (e.g. with bw_add_process_chain_program or bw_append_process_chain_dtp) and then insert the decision. A step that ends up with two incoming strands gets a collector inserted by the system on save. ' +
        'Positioning (exactly one): "before" guards an existing step — its incoming edges are rerouted into the decision and the continuing branch leads to it; ' +
        '"after" puts the decision between a step and its successors — the successors move onto the continuing branch, while steps reached only on error stay with the step. ' +
        'edge_mode applies to the edges into the decision: "both" (default) adds an on-success and an on-error edge, "success_only" only the on-success edge. Branch edges out of the decision are always on-success. ' +
        'Idempotent: if a DECISION step for the same variant is already in the chain, nothing is written. ' +
        'A 412 on the PUT means the ETag was stale (chain modified between read and write); the error reports this explicitly.',
      inputSchema: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: 'Process chain technical name (e.g. "CHAIN_NAME"). Case-insensitive.',
          },
          variant: {
            type: 'string',
            description: 'Decision variant technical name (e.g. "VARIANT_NAME"). Must exist and be active.',
          },
          description: {
            type: 'string',
            description: 'Optional step description. Defaults to the description of the variant.',
          },
          before: {
            type: 'string',
            description:
              'Insert the decision BEFORE this step. Node reference forms: a DTP or process-variant name; an aDSO held by an ADSOACT/ADSOREM node; the program of an ABAP step, or "PROGRAM/VARIANT"; a planning mode switch as "PLSWITCHL/ADSO_NAME" or "PLSWITCHP/ADSO_NAME"; a collector type ("AND"/"OR"); or "#<index>" using the step numbers printed by bw_get_process_chain.',
          },
          after: {
            type: 'string',
            description: 'Insert the decision AFTER this step, between it and its successors. Same node reference forms as "before". The step needs at least one successor and must not itself be a decision.',
          },
          continue_on: {
            type: 'string',
            enum: ['then', 'else'],
            description: 'Branch on which the existing strand continues: "then" (default, the first branch of the variant) or "else" (the second branch).',
          },
          other_branch_to: {
            type: 'string',
            description: 'Existing step the other branch leads to. Same node reference forms as "before".',
          },
          edge_mode: {
            type: 'string',
            enum: ['both', 'success_only'],
            description: 'Edges into the decision. "both" (default): on-success and on-error. "success_only": only on-success.',
          },
          activate: {
            type: 'boolean',
            description: 'If true, activate the chain immediately after the edit. Default false.',
          },
          transport_request: {
            type: 'string',
            description:
              'Optional transport request to record the change into. Only relevant when the chain is in a transportable package (not $TMP). ' +
              'If the chain is transportable and exactly one request is available, it is chosen automatically; pass this to disambiguate when several are available. ' +
              'Ignored for $TMP (local) chains.',
          },
        },
        required: ['name', 'variant', 'other_branch_to'],
      },
    },
    {
      name: 'bw_add_process_chain_plswitch',
      description:
        'Add planning mode switch steps for planning-enabled aDSOs to an existing Process Chain (RSPC), via the BW/4HANA Cockpit REST API: ' +
        'PLSWITCHL switches the aDSOs to load mode, PLSWITCHP back to planning mode. A planning-enabled aDSO accepts no loads in planning mode, so a chain that loads it typically runs ' +
        'switch to load mode → (deletion) → DTP → switch to planning mode. ' +
        'In-place edit: reads the current model, inserts the node(s) with their INLINE process variant, and PUTs it back. ' +
        'mode "load" or "plan" adds one step and needs exactly one of before, after or predecessor — there is no automatic append point, because a switch beside the chain start would switch at the wrong moment. ' +
        'mode "bracket" encloses an existing step ("around", usually the DTP): switch to load mode ahead of it, switch to planning mode behind it, in one save. ' +
        'Only aDSOs offered by the cockpit value help for this step are accepted (active and planning-enabled); others are refused before anything is written. ' +
        'edge_mode "both" (default) adds an on-success and an on-error edge per new link, so the switch back to planning mode also runs when the load fails; "success_only" adds only the on-success edge. ' +
        'Idempotent: a step of the same type for the same set of aDSOs is not added again. ' +
        'Existing switch steps can be referenced elsewhere as "PLSWITCHL/ADSO_NAME" or "PLSWITCHP/ADSO_NAME".',
      inputSchema: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: 'Process chain technical name (e.g. "CHAIN_NAME"). Case-insensitive.',
          },
          mode: {
            type: 'string',
            enum: ['load', 'plan', 'bracket'],
            description: '"load": add a switch to load mode (PLSWITCHL). "plan": add a switch to planning mode (PLSWITCHP). "bracket": add both around the step named in "around".',
          },
          datastores: {
            type: 'array',
            items: { type: 'string' },
            description: 'Planning-enabled aDSOs the step switches (e.g. ["ADSO_NAME"]). One step can switch several.',
          },
          description: {
            type: 'string',
            description: 'Optional step description (cosmetic, max. 60 characters). Defaults to the mode and the aDSO names.',
          },
          before: {
            type: 'string',
            description: 'mode "load"/"plan": insert the step BEFORE this node (a DTP/variant name, an aDSO held by an ADSOACT node, or "#<index>"). The target\'s incoming edges are rerouted through the new step.',
          },
          after: {
            type: 'string',
            description: 'mode "load"/"plan": insert the step AFTER this node — it runs between the target and its former successors.',
          },
          predecessor: {
            type: 'string',
            description: 'mode "load"/"plan": append the step behind this node without rerouting the node\'s other successors.',
          },
          around: {
            type: 'string',
            description: 'mode "bracket" only: the step to enclose (usually the DTP that loads the aDSO).',
          },
          edge_mode: {
            type: 'string',
            enum: ['both', 'success_only'],
            description: '"both" (default): add an on-success and an on-error edge per new link. "success_only": add only the on-success edge.',
          },
          activate: {
            type: 'boolean',
            description: 'If true, activate the chain immediately after the edit. Default false.',
          },
          transport_request: {
            type: 'string',
            description:
              'Optional transport request to record the change into. Only relevant when the chain is in a transportable package (not $TMP). ' +
              'If the chain is transportable and exactly one request is available, it is chosen automatically; pass this to disambiguate when several are available. ' +
              'Ignored for $TMP (local) chains.',
          },
        },
        required: ['name', 'mode', 'datastores'],
      },
    },
    {
      name: 'bw_add_process_chain_edge',
      description:
        'Add one dependency (edge) between two existing steps of a Process Chain (RSPC), via the BW/4HANA Cockpit REST API. ' +
        'In-place edit: reads the current model, appends the edge, and PUTs it back. ' +
        'Use this to repair the wiring of a chain — for example to connect the end of a newly inserted block to the step that must run after it. ' +
        'Note that an "always continue" dependency is TWO edges (one on-success, one on-error): call this twice, once with status "positive" and once with "negative". ' +
        'Idempotent: an identical edge is skipped without writing. ' +
        'A 412 on the PUT means the ETag was stale (chain modified between read and write); the error reports this explicitly.',
      inputSchema: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: 'Process chain technical name (e.g. "CHAIN_NAME"). Case-insensitive.',
          },
          from: {
            type: 'string',
            description:
              'Source step. Node reference forms: a DTP or process-variant name; an aDSO held by an ADSOACT/ADSOREM node; the program of an ABAP step, or "PROGRAM/VARIANT"; a planning mode switch as "PLSWITCHL/ADSO_NAME" or "PLSWITCHP/ADSO_NAME"; ' +
              '"TRIGGER" or a collector type ("AND"/"OR"); or "#<index>" using the step numbers printed by bw_get_process_chain. An ambiguous name is rejected with the candidates listed.',
          },
          to: {
            type: 'string',
            description: 'Target step. Same reference forms as "from".',
          },
          status: {
            type: 'string',
            enum: ['neutral', 'positive', 'negative'],
            description:
              'Edge condition: "positive" = on success, "negative" = on error, "neutral" = unconditional. ' +
              'Defaults to "neutral" when the source is the TRIGGER or a collector (neither can succeed or fail), "positive" otherwise.',
          },
          sub_status: {
            type: 'string',
            description:
              'Branch condition for an edge leaving a DECISION step: the branch EVENTNO, e.g. "01" (THEN/JA) or "02" (ELSE/NEIN). ' +
              'Defaults to "00" (a normal, non-branch edge). A branch edge is always "positive".',
          },
          activate: {
            type: 'boolean',
            description: 'If true, activate the chain immediately after the edit. Default false.',
          },
          transport_request: {
            type: 'string',
            description:
              'Optional transport request to record the change into. Only relevant when the chain is in a transportable package (not $TMP). ' +
              'If the chain is transportable and exactly one request is available, it is chosen automatically; pass this to disambiguate when several are available. ' +
              'Ignored for $TMP (local) chains.',
          },
        },
        required: ['name', 'from', 'to'],
      },
    },
    {
      name: 'bw_remove_process_chain_edge',
      description:
        'Remove the dependency (edge) between two existing steps of a Process Chain (RSPC), via the BW/4HANA Cockpit REST API. ' +
        'In-place edit: reads the current model, drops the matching edge(s), and PUTs it back. ' +
        'By default every edge between the two steps is removed, which is what an "always continue" dependency needs (it is stored as an on-success plus an on-error edge); pass status to remove just one of them. ' +
        'Use this together with bw_add_process_chain_edge to re-route a mis-wired chain. ' +
        'Removing an edge can leave a step unreachable from the start — the chain will not activate until every step has a path from the trigger. ' +
        'Reports a skip when no matching edge exists. ' +
        'A 412 on the PUT means the ETag was stale (chain modified between read and write); the error reports this explicitly.',
      inputSchema: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: 'Process chain technical name (e.g. "CHAIN_NAME"). Case-insensitive.',
          },
          from: {
            type: 'string',
            description:
              'Source step. Node reference forms: a DTP or process-variant name; an aDSO held by an ADSOACT/ADSOREM node; the program of an ABAP step, or "PROGRAM/VARIANT"; a planning mode switch as "PLSWITCHL/ADSO_NAME" or "PLSWITCHP/ADSO_NAME"; ' +
              '"TRIGGER" or a collector type ("AND"/"OR"); or "#<index>" using the step numbers printed by bw_get_process_chain.',
          },
          to: {
            type: 'string',
            description: 'Target step. Same reference forms as "from".',
          },
          status: {
            type: 'string',
            enum: ['neutral', 'positive', 'negative'],
            description: 'Remove only edges with this condition. Omit to remove every edge between the two steps.',
          },
          sub_status: {
            type: 'string',
            description: 'Remove only edges with this branch condition (a DECISION branch EVENTNO, e.g. "01"). Omit to ignore the branch condition.',
          },
          activate: {
            type: 'boolean',
            description: 'If true, activate the chain immediately after the edit. Default false.',
          },
          transport_request: {
            type: 'string',
            description:
              'Optional transport request to record the change into. Only relevant when the chain is in a transportable package (not $TMP). ' +
              'If the chain is transportable and exactly one request is available, it is chosen automatically; pass this to disambiguate when several are available. ' +
              'Ignored for $TMP (local) chains.',
          },
        },
        required: ['name', 'from', 'to'],
      },
    },
    {
      name: 'bw_remove_process_chain_step',
      description:
        'Remove one step (node) from a Process Chain (RSPC), via the BW/4HANA Cockpit REST API. ' +
        'In-place edit: reads the current model, drops the node together with every edge touching it and its inline process variant, and PUTs it back. ' +
        'By default the gap is bridged — every predecessor of the removed step takes over every successor, keeping the condition of the edge that ran into the removed step — so the strand stays connected. Pass reconnect=false to leave the successors disconnected. ' +
        'Use this to roll back a step that was inserted in the wrong place. ' +
        'The TRIGGER (Start) step cannot be removed. ' +
        'A 412 on the PUT means the ETag was stale (chain modified between read and write); the error reports this explicitly.',
      inputSchema: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: 'Process chain technical name (e.g. "CHAIN_NAME"). Case-insensitive.',
          },
          step: {
            type: 'string',
            description:
              'Step to remove. Node reference forms: a DTP or process-variant name; an aDSO held by an ADSOACT/ADSOREM node; the program of an ABAP step, or "PROGRAM/VARIANT"; a planning mode switch as "PLSWITCHL/ADSO_NAME" or "PLSWITCHP/ADSO_NAME"; ' +
              'a collector type ("AND"/"OR"); or "#<index>" using the step numbers printed by bw_get_process_chain. An ambiguous name is rejected with the candidates listed — use "#<index>" then.',
          },
          reconnect: {
            type: 'boolean',
            description:
              'true (default): bridge the gap so each predecessor of the removed step links to each of its successors. ' +
              'false: drop the edges without bridging, which leaves the successors as a strand nothing leads to (the chain then will not activate until they are re-wired with bw_add_process_chain_edge).',
          },
          activate: {
            type: 'boolean',
            description: 'If true, activate the chain immediately after the edit. Default false.',
          },
          transport_request: {
            type: 'string',
            description:
              'Optional transport request to record the change into. Only relevant when the chain is in a transportable package (not $TMP). ' +
              'If the chain is transportable and exactly one request is available, it is chosen automatically; pass this to disambiguate when several are available. ' +
              'Ignored for $TMP (local) chains.',
          },
        },
        required: ['name', 'step'],
      },
    },
    {
      name: 'bw_create_transport_task',
      description:
        'Add a task (sub-request) for a user to an existing workbench transport request. ' +
        'Single ADT call, no lock or activation. The parent request must be modifiable. ' +
        'Returns the created task number.',
      inputSchema: {
        type: 'object',
        properties: {
          transport_request: {
            type: 'string',
            description: 'Parent workbench transport request number (e.g. DEVK900123).',
          },
          user: {
            type: 'string',
            description: 'Target user the task is created for (task owner), e.g. "USERNAME".',
          },
        },
        required: ['transport_request', 'user'],
      },
    },
    {
      name: 'bw_move_transport_objects',
      description:
        'Move objects recorded on one transport task to a task of another request; the lock on each object moves along. ' +
        'SAP does not move objects between two tasks of the same request. ' +
        'All objects are moved or none. The objects themselves are not changed or activated. ' +
        'To move a whole task under another request use bw_reassign_transport_task. ' +
        'bw_list_changeable_transports with include_objects shows the tasks and what is recorded on them.',
      inputSchema: {
        type: 'object',
        properties: {
          source: {
            type: 'string',
            description: 'Task the objects are recorded on now (e.g. DEVK900123). A request only where the objects are recorded on the request itself.',
          },
          target: {
            type: 'string',
            description: 'Task of another request to move the objects to. Given a request, its modifiable task of the source task\'s owner is used, if there is exactly one.',
          },
          objects: {
            type: 'array',
            description: 'The objects to move. Either this or all_objects.',
            items: {
              type: 'object',
              properties: {
                type: { type: 'string', description: 'Object type as recorded, e.g. "ADSO", "TRFN", "DTPA", "CLAS".' },
                name: { type: 'string', description: 'Object name as recorded (e.g. "OBJECT_NAME").' },
                pgmid: { type: 'string', description: 'Program id, e.g. "R3TR" or "LIMU". Only needed when type and name are recorded under more than one.' },
              },
              required: ['type', 'name'],
            },
          },
          all_objects: {
            type: 'boolean',
            description: 'true moves everything recorded on the source and leaves the empty task behind.',
          },
        },
        required: ['source', 'target'],
      },
    },
    {
      name: 'bw_reassign_transport_task',
      description:
        'Reassign a task with everything recorded on it to another transport request. Task number, owner, objects and locks stay; only the request above it changes. ' +
        'Task and target request must be modifiable. To move single objects use bw_move_transport_objects.',
      inputSchema: {
        type: 'object',
        properties: {
          task: {
            type: 'string',
            description: 'Task to reassign (e.g. DEVK900124).',
          },
          target_request: {
            type: 'string',
            description: 'Request the task is placed under (e.g. DEVK900130).',
          },
        },
        required: ['task', 'target_request'],
      },
    },
    {
      name: 'bw_list_bpf_templates',
      description:
        'List the BPC Business Process Flow templates of an environment: id, description, status (A released, E draft in editing), ' +
        'version, validity and who holds the lock.',
      inputSchema: {
        type: 'object',
        properties: { environment: BPF_ENVIRONMENT, format: BPF_FORMAT },
        required: ['environment'],
      },
    },
    {
      name: 'bw_list_bpf_template_versions',
      description:
        'List the versions of a BPF template with their status: A released (one per template), I earlier version, E draft in editing with its lock user.',
      inputSchema: {
        type: 'object',
        properties: { environment: BPF_ENVIRONMENT, template_id: BPF_TEMPLATE, format: BPF_FORMAT },
        required: ['environment', 'template_id'],
      },
    },
    {
      name: 'bw_get_bpf_template',
      description:
        'Read a BPF template in full: header, identity dimensions, process owners, the activities in their order with driving dimension and members, ' +
        'and per activity the actions of its workspace resolved — type, name, target (workbook, query, or web application role/instance/alias), and for every ' +
        'variable or parameter whether it is filled from the context, has a fixed value (which), or is not prefilled. ' +
        'A variable or parameter that is not prefilled is listed as a warning: such an action looks complete but passes no context. ' +
        'Reads the released version by default; version or draft selects another.',
      inputSchema: {
        type: 'object',
        properties: {
          environment: BPF_ENVIRONMENT,
          template_id: BPF_TEMPLATE,
          version: { type: 'string', description: 'Version to read (e.g. "0003"). Default: the released version.' },
          draft: { type: 'boolean', description: 'Read the draft instead of the released version (default false).' },
          resolve_actions: { type: 'boolean', description: 'Read the workspaces and resolve their actions (default true). false returns the template alone.' },
          format: BPF_FORMAT,
        },
        required: ['environment', 'template_id'],
      },
    },
    {
      name: 'bw_get_bpf_report_variables',
      description:
        'List the variables of an Analysis for Office workbook or a query as a BPF action can prefill them: per data source the variables with text, ' +
        'selection type, reference characteristic and whether they are mandatory. The reference characteristic decides whether a variable can be filled from the workspace context.',
      inputSchema: {
        type: 'object',
        properties: {
          object_name: { type: 'string', description: 'Technical name of the workbook or query (e.g. "WORKBOOK_NAME").' },
          object_type: { type: 'string', enum: ['workbook', 'query'], description: '"workbook" (default) or "query".' },
          format: BPF_FORMAT,
        },
        required: ['object_name'],
      },
    },
    {
      name: 'bw_list_bpf_web_applications',
      description:
        'List the web applications registered for BPC, which a BPF action of type open_web_application can open. With role and instance (or alias) ' +
        'the parameters of one application: name, and the InfoObject a parameter refers to, which decides whether it takes the context or a text.',
      inputSchema: {
        type: 'object',
        properties: {
          role: { type: 'string', description: 'Launchpad role of the application (e.g. "ROLE_NAME").' },
          instance: { type: 'string', description: 'Launchpad instance of the application.' },
          alias: { type: 'string', description: 'Application alias, instead of or in addition to role and instance.' },
          format: BPF_FORMAT,
        },
      },
    },
    {
      name: 'bw_create_bpf_template',
      description:
        'Create a BPF template as a draft: id, description, identity dimensions, process owners and options. Activities are added afterwards; ' +
        'the template takes effect once it is activated.',
      inputSchema: {
        type: 'object',
        properties: {
          environment: BPF_ENVIRONMENT,
          template_id: BPF_TEMPLATE,
          description: { type: 'string', description: 'Description of the template.' },
          identity_dimensions: { type: 'array', items: { type: 'string' }, description: 'InfoObjects that identify a process instance (e.g. ["INFOOBJECT_NAME"]).' },
          owners: { type: 'array', items: { type: 'string' }, description: 'Users who own the process (e.g. ["USERNAME"]).' },
          owner_teams: { type: 'array', items: { type: 'string' }, description: 'Teams who own the process, in addition to or instead of users.' },
          check_current_step_only: { type: 'boolean', description: 'Option CheckCurrentStepOnly (default true).' },
          only_process_owner_reopen: { type: 'boolean', description: 'Option OnlyPOReopen: only the process owner may reopen an activity (default false).' },
        },
        required: ['environment', 'template_id', 'description', 'identity_dimensions', 'owners'],
      },
    },
    {
      name: 'bw_copy_bpf_template',
      description: 'Copy a BPF template under a new id, as a draft, with its activities and workspaces.',
      inputSchema: {
        type: 'object',
        properties: {
          environment: BPF_ENVIRONMENT,
          template_id: { type: 'string', description: 'Id of the new template (e.g. "TEMPLATE_COPY").' },
          source_template_id: { type: 'string', description: 'Id of the template to copy.' },
          description: { type: 'string', description: 'Description of the new template.' },
        },
        required: ['environment', 'template_id', 'source_template_id', 'description'],
      },
    },
    {
      name: 'bw_new_bpf_template_version',
      description:
        'Create the next version of a released BPF template as a draft. A released template is read-only, so this comes before any change. ' +
        'Every activity and workspace is copied under new ids, and the draft stays locked for the calling user until it is activated, deleted or unlocked.',
      inputSchema: { type: 'object', properties: { environment: BPF_ENVIRONMENT, template_id: BPF_TEMPLATE }, required: ['environment', 'template_id'] },
    },
    {
      name: 'bw_edit_bpf_template',
      description: 'Take the draft of a BPF template into editing: locks it for the calling user and returns the draft.',
      inputSchema: { type: 'object', properties: { environment: BPF_ENVIRONMENT, template_id: BPF_TEMPLATE }, required: ['environment', 'template_id'] },
    },
    {
      name: 'bw_update_bpf_template',
      description: 'Change the header of a BPF template draft: description, identity dimensions, process owners, options. Only what is passed changes.',
      inputSchema: {
        type: 'object',
        properties: {
          environment: BPF_ENVIRONMENT,
          template_id: BPF_TEMPLATE,
          description: { type: 'string', description: 'New description.' },
          identity_dimensions: { type: 'array', items: { type: 'string' }, description: 'The complete new list of identity dimensions.' },
          owners: { type: 'array', items: { type: 'string' }, description: 'The complete new list of users who own the process.' },
          owner_teams: { type: 'array', items: { type: 'string' }, description: 'The complete new list of teams who own the process.' },
          check_current_step_only: { type: 'boolean', description: 'Option CheckCurrentStepOnly.' },
          only_process_owner_reopen: { type: 'boolean', description: 'Option OnlyPOReopen.' },
          auto_new_version: BPF_AUTO_VERSION,
        },
        required: ['environment', 'template_id'],
      },
    },
    {
      name: 'bw_validate_bpf_template',
      description:
        'Check a BPF template as the web client does before activation, and list the result with the template and its warnings about variables and parameters that are not prefilled.',
      inputSchema: { type: 'object', properties: { environment: BPF_ENVIRONMENT, template_id: BPF_TEMPLATE }, required: ['environment', 'template_id'] },
    },
    {
      name: 'bw_activate_bpf_template',
      description:
        'Activate (release) the draft of a BPF template. The released version takes effect for new process instances only; the answer names instances that stay on an earlier version. ' +
        'Nothing is recorded on a transport request: bw_add_bpf_template_to_transport does that.',
      inputSchema: { type: 'object', properties: { environment: BPF_ENVIRONMENT, template_id: BPF_TEMPLATE }, required: ['environment', 'template_id'] },
    },
    {
      name: 'bw_unlock_bpf_template',
      description: 'Release the lock a user holds on the draft of a BPF template. A draft left locked blocks everyone else.',
      inputSchema: { type: 'object', properties: { environment: BPF_ENVIRONMENT, template_id: BPF_TEMPLATE }, required: ['environment', 'template_id'] },
    },
    {
      name: 'bw_delete_bpf_template_draft',
      description:
        'Delete the draft of a BPF template. Released versions stay: a released template can only be deleted with the report RSBPCB_DELETE_BPF_TMPL, and the answer says so when there is no draft.',
      inputSchema: { type: 'object', properties: { environment: BPF_ENVIRONMENT, template_id: BPF_TEMPLATE }, required: ['environment', 'template_id'] },
    },
    {
      name: 'bw_add_bpf_template_to_transport',
      description:
        'Write a BPF template (R3TR BBPF, environment padded to 20 characters plus template id) to a transport request through the BW transport connection. ' +
        'The BPF services record nothing themselves. Not verified for this object type: the answer says how to confirm the entry before the request is released.',
      inputSchema: {
        type: 'object',
        properties: {
          environment: BPF_ENVIRONMENT,
          template_id: BPF_TEMPLATE,
          transport: { type: 'string', description: 'Transport request number (e.g. DEVK900123).' },
          package: { type: 'string', description: 'Package the object directory entry of the template is assigned to (e.g. "Z_PACKAGE").' },
        },
        required: ['environment', 'template_id', 'transport', 'package'],
      },
    },
    {
      name: 'bw_add_bpf_activity',
      description:
        'Add an activity to a BPF template draft and create the workspace of its performer. The workspace is built after an existing one of the template ' +
        '(or the one named with pattern_template_id and pattern_activity), with a context bar of the identity dimensions plus the driving dimension; it starts without actions.',
      inputSchema: {
        type: 'object',
        properties: {
          environment: BPF_ENVIRONMENT,
          template_id: BPF_TEMPLATE,
          name: { type: 'string', description: 'Name of the activity.' },
          instruction: { type: 'string', description: 'Instruction text shown to the performer.' },
          position: { type: 'number', description: 'Position among the activities, 1 = first. Default: at the end.' },
          driving_dimension: { type: 'string', description: 'InfoObject that drives the activity: one activity instance per member (e.g. "INFOOBJECT_NAME").' },
          members: { type: 'array', items: { type: 'string' }, description: 'Members of the driving dimension the activity runs for, in internal format.' },
          allow_reopen: { type: 'boolean', description: 'Whether the activity may be reopened (default false).' },
          require_review: { type: 'boolean', description: 'Whether a reviewer approves or rejects the activity after the performer submits it (default false). The reviewers are named per instance.' },
          open_criteria: { type: 'string', description: 'OpenCriteria as stored: "M" opens the activity when the context matches, any other value for all. Default: as the pattern activity.' },
          pattern_template_id: { type: 'string', description: 'Template whose activity serves as the pattern for the workspace. Default: this template.' },
          pattern_activity: { type: ['string', 'number'], description: 'Activity whose workspace serves as the pattern, by name or ordinal. Default: one with the same driving dimension, else the first.' },
          auto_new_version: BPF_AUTO_VERSION,
        },
        required: ['environment', 'template_id', 'name', 'driving_dimension', 'members'],
      },
    },
    {
      name: 'bw_update_bpf_activity',
      description:
        'Change an activity of a BPF template draft: name, instruction, driving dimension and members, AllowReopen, OpenCriteria. A new driving dimension is carried into the context bar of the workspace.',
      inputSchema: {
        type: 'object',
        properties: {
          environment: BPF_ENVIRONMENT,
          template_id: BPF_TEMPLATE,
          activity: BPF_ACTIVITY_REF,
          new_name: { type: 'string', description: 'New name of the activity.' },
          instruction: { type: 'string', description: 'New instruction text.' },
          driving_dimension: { type: 'string', description: 'New driving dimension; members must be passed with it.' },
          members: { type: 'array', items: { type: 'string' }, description: 'The complete new list of members of the driving dimension, in internal format.' },
          allow_reopen: { type: 'boolean', description: 'Whether the activity may be reopened.' },
          require_review: { type: 'boolean', description: 'Whether a reviewer approves or rejects the activity after the performer submits it. The reviewers are named per instance.' },
          open_criteria: { type: 'string', description: 'OpenCriteria as stored: "M" for a matching context, any other value for all.' },
          auto_new_version: BPF_AUTO_VERSION,
        },
        required: ['environment', 'template_id', 'activity'],
      },
    },
    {
      name: 'bw_remove_bpf_activity',
      description: 'Remove an activity from a BPF template draft; the following activities move up.',
      inputSchema: {
        type: 'object',
        properties: { environment: BPF_ENVIRONMENT, template_id: BPF_TEMPLATE, activity: BPF_ACTIVITY_REF, auto_new_version: BPF_AUTO_VERSION },
        required: ['environment', 'template_id', 'activity'],
      },
    },
    {
      name: 'bw_move_bpf_activity',
      description: 'Move an activity of a BPF template draft to another position in the order of the activities.',
      inputSchema: {
        type: 'object',
        properties: {
          environment: BPF_ENVIRONMENT,
          template_id: BPF_TEMPLATE,
          activity: BPF_ACTIVITY_REF,
          position: { type: 'number', description: 'New position, 1 = first.' },
          auto_new_version: BPF_AUTO_VERSION,
        },
        required: ['environment', 'template_id', 'activity', 'position'],
      },
    },
    {
      name: 'bw_add_bpf_action',
      description:
        'Add an action to the workspace of an activity of a BPF template draft: open a workbook, open a query, open a registered web application, or open a URL. ' +
        'For a workbook or query the tool reads its variables and builds the variable assignment: name each variable to fill from the context or with fixed values; ' +
        'a variable that gets neither is reported, mandatory ones in particular. Context is accepted only where the reference characteristic is an identity dimension ' +
        'or the driving dimension. For a web application the tool reads the registered entry and its parameters and builds the properties.',
      inputSchema: {
        type: 'object',
        properties: {
          environment: BPF_ENVIRONMENT,
          template_id: BPF_TEMPLATE,
          activity: BPF_ACTIVITY_REF,
          human_role: BPF_HUMAN_ROLE,
          action_type: { type: 'string', enum: ['open_workbook', 'open_query', 'open_web_application', 'open_url'], description: 'What the action does.' },
          name: { type: 'string', description: 'Text the action shows in the workspace.' },
          description: { type: 'string', description: 'Description of the action.' },
          position: { type: 'number', description: 'Position among the actions, 1 = first. Default: at the end.' },
          ...BPF_ACTION_TARGET,
          auto_new_version: BPF_AUTO_VERSION,
        },
        required: ['environment', 'template_id', 'activity', 'action_type', 'name'],
      },
    },
    {
      name: 'bw_update_bpf_action',
      description:
        'Change an action in the workspace of an activity of a BPF template draft: name, description, target, variable or parameter assignment. ' +
        'A variable or parameter that is not named keeps its assignment; what stays without context or value is reported.',
      inputSchema: {
        type: 'object',
        properties: {
          environment: BPF_ENVIRONMENT,
          template_id: BPF_TEMPLATE,
          activity: BPF_ACTIVITY_REF,
          human_role: BPF_HUMAN_ROLE,
          action: BPF_ACTION_REF,
          new_name: { type: 'string', description: 'New text of the action.' },
          description: { type: 'string', description: 'New description of the action.' },
          ...BPF_ACTION_TARGET,
          auto_new_version: BPF_AUTO_VERSION,
        },
        required: ['environment', 'template_id', 'activity', 'action'],
      },
    },
    {
      name: 'bw_remove_bpf_action',
      description: 'Remove an action from the workspace of an activity of a BPF template draft.',
      inputSchema: {
        type: 'object',
        properties: {
          environment: BPF_ENVIRONMENT,
          template_id: BPF_TEMPLATE,
          activity: BPF_ACTIVITY_REF,
          human_role: BPF_HUMAN_ROLE,
          action: BPF_ACTION_REF,
          auto_new_version: BPF_AUTO_VERSION,
        },
        required: ['environment', 'template_id', 'activity', 'action'],
      },
    },
    {
      name: 'bw_move_bpf_action',
      description: 'Move an action to another position among the actions of a workspace of a BPF template draft.',
      inputSchema: {
        type: 'object',
        properties: {
          environment: BPF_ENVIRONMENT,
          template_id: BPF_TEMPLATE,
          activity: BPF_ACTIVITY_REF,
          human_role: BPF_HUMAN_ROLE,
          action: BPF_ACTION_REF,
          position: { type: 'number', description: 'New position, 1 = first.' },
          auto_new_version: BPF_AUTO_VERSION,
        },
        required: ['environment', 'template_id', 'activity', 'action', 'position'],
      },
    },
    {
      name: 'bw_get_bpf_monitor',
      description: 'The BPF process monitor of an environment: every process instance visible to the calling user, with template, version, status, context and owner.',
      inputSchema: { type: 'object', properties: { environment: BPF_ENVIRONMENT, format: BPF_FORMAT }, required: ['environment'] },
    },
    {
      name: 'bw_list_bpf_instances',
      description: 'List the process instances of a BPF template, of all versions or of one.',
      inputSchema: {
        type: 'object',
        properties: {
          environment: BPF_ENVIRONMENT,
          template_id: BPF_TEMPLATE,
          version: { type: 'string', description: 'Only instances of this template version (e.g. "0003"). Default: all versions.' },
          format: BPF_FORMAT,
        },
        required: ['environment', 'template_id'],
      },
    },
    {
      name: 'bw_get_bpf_instance',
      description:
        'Read one BPF process instance: status, context values, owner, template version, and its activity instances with ordinal, name, value of the driving dimension, status, performers and id. ' +
        'Says so when the instance runs on an earlier template version than the released one.',
      inputSchema: { type: 'object', properties: { environment: BPF_ENVIRONMENT, instance_id: BPF_INSTANCE, format: BPF_FORMAT }, required: ['environment', 'instance_id'] },
    },
    {
      name: 'bw_list_bpf_todo',
      description: 'The BPF to-do list of the calling user: the process instances with something to do, or with instance_id the activities of that instance.',
      inputSchema: {
        type: 'object',
        properties: { environment: BPF_ENVIRONMENT, instance_id: { type: 'string', description: 'Instance whose activities to list. Default: the instances.' }, format: BPF_FORMAT },
        required: ['environment'],
      },
    },
    {
      name: 'bw_list_bpf_reopen_activities',
      description: 'List the activities of a BPF process instance that can be reopened.',
      inputSchema: { type: 'object', properties: { environment: BPF_ENVIRONMENT, instance_id: BPF_INSTANCE, format: BPF_FORMAT }, required: ['environment', 'instance_id'] },
    },
    {
      name: 'bw_create_bpf_instance',
      description:
        'Create a process instance of a BPF template: one context value per identity dimension, in internal format, and the owners. ' +
        'Uses the released version of the template, refuses when a context value is missing, assigns performers and reviewers to the activity instances when given, and starts the instance when asked to.',
      inputSchema: {
        type: 'object',
        properties: {
          environment: BPF_ENVIRONMENT,
          template_id: BPF_TEMPLATE,
          context: {
            type: 'array',
            description: 'One value per identity dimension of the template.',
            items: {
              type: 'object',
              properties: {
                dimension: { type: 'string', description: 'Identity dimension (InfoObject).' },
                member: { type: 'string', description: 'Value in internal format; for a compounded characteristic the composed key.' },
              },
              required: ['dimension', 'member'],
            },
          },
          owners: { type: 'array', items: { type: 'string' }, description: 'Users who own the instance (e.g. ["USERNAME"]).' },
          template_version: { type: 'string', description: 'Expected template version. An instance is created on the released version only; another version is refused.' },
          start: { type: 'boolean', description: 'Start the instance right after creating it (default false).' },
          performers: { type: 'array', items: { type: 'string' }, description: "Users who perform the activities; assigned to every activity instance right after creating. Without performers the activities are in nobody's to-do list." },
          performer_teams: { type: 'array', items: { type: 'string' }, description: 'Teams who perform the activities, assigned the same way.' },
          reviewers: { type: 'array', items: { type: 'string' }, description: 'Users who review the activities, assigned the same way. Needed when an activity requires a review.' },
          reviewer_teams: { type: 'array', items: { type: 'string' }, description: 'Teams who review the activities, assigned the same way.' },
        },
        required: ['environment', 'template_id', 'context', 'owners'],
      },
    },
    ...(['start', 'suspend', 'resume', 'reset', 'finalize', 'archive'] as const).map((verb) => ({
      name: `bw_${verb}_bpf_instance`,
      description: BPF_INSTANCE_VERBS[verb],
      inputSchema: {
        type: 'object' as const,
        properties: { environment: BPF_ENVIRONMENT, instance_id: BPF_INSTANCE },
        required: ['environment', 'instance_id'],
      },
    })),
    {
      name: 'bw_delete_bpf_instance',
      description: 'Delete a BPF process instance. An instance is deleted while suspended: a running one is refused unless suspend_first asks to suspend it in the same call. A finalized instance cannot be deleted, only archived.',
      inputSchema: {
        type: 'object',
        properties: {
          environment: BPF_ENVIRONMENT,
          instance_id: BPF_INSTANCE,
          suspend_first: { type: 'boolean', description: 'Suspend an instance that is active or waits to be finalized before deleting it (default false).' },
        },
        required: ['environment', 'instance_id'],
      },
    },
    {
      name: 'bw_change_bpf_instance_owner',
      description: 'Change the owner of a BPF process instance. The users given replace the owners in place; a team cannot own an instance.',
      inputSchema: {
        type: 'object',
        properties: {
          environment: BPF_ENVIRONMENT,
          instance_id: BPF_INSTANCE,
          owners: { type: 'array', items: { type: 'string' }, description: 'The users who own the instance from now on.' },
        },
        required: ['environment', 'instance_id', 'owners'],
      },
    },
    {
      name: 'bw_set_bpf_activity_performers',
      description:
        'Set the performers and reviewers of the activity instances of a BPF process instance: of all of them, or of the one that activity (with member) or activity_instance_id names. ' +
        'The users and teams given for a role replace the people in that role; a role that is not given keeps them. ' +
        "An activity instance without a performer is in nobody's to-do list and cannot be completed, and one that requires a review needs a reviewer.",
      inputSchema: {
        type: 'object',
        properties: {
          environment: BPF_ENVIRONMENT,
          instance_id: BPF_INSTANCE,
          performers: { type: 'array', items: { type: 'string' }, description: 'Users who perform the activity from now on (e.g. ["USERNAME"]).' },
          performer_teams: { type: 'array', items: { type: 'string' }, description: 'Teams who perform the activity from now on.' },
          reviewers: { type: 'array', items: { type: 'string' }, description: 'Users who review the activity from now on.' },
          reviewer_teams: { type: 'array', items: { type: 'string' }, description: 'Teams who review the activity from now on.' },
          activity: { type: ['string', 'number'], description: 'Only this activity, by name or ordinal. Default: every activity instance.' },
          member: { type: 'string', description: 'Value of the driving dimension, where the activity has an instance per value.' },
          activity_instance_id: { type: 'string', description: 'Only this activity instance, by id.' },
        },
        required: ['environment', 'instance_id'],
      },
    },
    ...(['complete', 'reopen', 'approve', 'reject'] as const).map((verb) => ({
      name: `bw_${verb}_bpf_activity`,
      description: BPF_ACTIVITY_VERBS[verb],
      inputSchema: {
        type: 'object' as const,
        properties: {
          environment: BPF_ENVIRONMENT,
          activity_instance_id: { type: 'string', description: 'Id of the activity instance. Or pass instance_id with activity and member.' },
          instance_id: { type: 'string', description: 'Process instance; with it the new status is read back and checked. Without it the change is not confirmed.' },
          activity: { type: ['string', 'number'], description: 'Activity by name or ordinal, together with instance_id.' },
          member: { type: 'string', description: 'Value of the driving dimension, where the activity has an instance per value.' },
        },
        required: ['environment'],
      },
    })),
];

// ── Tool handlers ─────────────────────────────────────────────────────────────

async function handleToolCall(
  request: { params: { name: string; arguments?: Record<string, unknown> } },
  extra: { authInfo?: AuthInfo },
): Promise<{ content: Array<{ type: 'text'; text: string }>; isError?: boolean }> {
  const { name } = request.params;

  // A name that is no tool at all is a protocol error for every caller. Checked first: the
  // scope check below treats anything unrecognised as a write tool and would tell a reader
  // to ask for a role that would not help either.
  if (!TOOL_DEFINITIONS.some((t) => t.name === name)) {
    throw new McpError(ErrorCode.InvalidParams, `Unknown tool: ${name}`);
  }

  // Deny before doing any work. stdio has no authInfo and nothing to check.
  if (!mayCall(name, extra.authInfo)) {
    // Naming every scope that would admit the tool, because two of them overlap: a query
    // definition is readable under 'read' and under 'analyst', and a caller told only about
    // one of them would ask for the wrong role.
    const admitted = scopesFor(name).map((s) => `'${s}'`).join(' or ');
    throw new McpError(ErrorCode.InvalidRequest, `Tool '${name}' requires the ${admitted} scope.`);
  }

  const definition = TOOL_DEFINITIONS.find((t) => t.name === name);
  const args = withoutNulls(definition, request.params.arguments);

  // A write tool that ignored an argument it does not know would report a change it never made,
  // and a read tool that ignored a filter would return more than was asked for.
  const refused = undeclaredArguments(definition, args);
  if (refused) return { content: [{ type: 'text', text: refused }], isError: true };

  // The handlers trust the types the schema names, so the schema is enforced before one runs.
  const invalid = invalidArguments(definition, args);
  if (invalid) return { content: [{ type: 'text', text: invalid }], isError: true };

  // HTTP: the per-request client, whose identity came from XSUAA and the destination.
  // stdio: no request context, so read the environment exactly as before.
  const client = currentClient() ?? createClientFromEnv();

  try {
    await ensureMediaTypes(client);

    // A client that cached the tool list before detection, or from another instance, can
    // still call a tool this system cannot answer. Say so instead of sending the request
    // to BW, where it would come back as an ICF error page.
    const unavailable = unavailableReason(name, await ensurePlatform(client));
    if (unavailable) {
      return { content: [{ type: 'text', text: unavailable }], isError: true };
    }

    let text: string;

    switch (name) {
      case 'bw_search':
        text = await bwSearch(
          client,
          args?.search_term as string,
          args?.object_type as string | undefined,
          { from: args?.changed_from as string | undefined, to: args?.changed_to as string | undefined },
          args?.changed_from || args?.changed_to ? (await ensurePlatform(client)).platform : undefined,
        );
        break;

      case 'bw_xref':
        text = await bwXref(
          client,
          args?.object_type as string,
          args?.object_name as string,
          args?.source_system as string | undefined,
          (await ensurePlatform(client)).platform,
        );
        break;

      case 'bw_get_adso':
        text = await bwGetAdso(
          client,
          args?.adso_name as string,
          args?.format as 'text' | 'raw' | undefined ?? 'text',
        );
        break;

      case 'bw_create_adso':
        text = await bwCreateAdso(
          client,
          args?.adso_name as string,
          args?.label as string,
          args?.info_area as string,
          (args?.action as 'from_template' | 'empty') ?? 'from_template',
          args?.template_name as string | undefined,
          (args?.template_type as 'ADSO' | 'RSDS') ?? 'ADSO',
          args?.source_system as string | undefined,
          (args?.adso_type as string) ?? 'standard',
          (args?.package as string) ?? '$TMP',
          (args?.write_interface as boolean) ?? false
        );
        break;

      case 'bw_update_adso':
        if (args?.action === 'update_settings') {
          const s = (args?.settings ?? {}) as Record<string, unknown>;
          const settings: AdsoSettings = {
            adsoType: s['adso_type'] as AdsoSettings['adsoType'],
            writeChangelog: s['write_changelog'] as boolean | undefined,
            snapShotScenario: s['snap_shot_scenario'] as boolean | undefined,
            uniqueDataRecords: s['unique_data_records'] as boolean | undefined,
            planningMode: s['planning_mode'] as boolean | undefined,
            writeInterface: s['write_interface'] as boolean | undefined,
            temperatureSchema: s['temperature_schema'] as AdsoSettings['temperatureSchema'],
            memoryOptimizedKey: s['memory_optimized_key'] as boolean | undefined,
            suppressCompoundIndex: s['suppress_compound_index'] as boolean | undefined,
            expectedRowCount: s['expected_row_count'] as number | undefined,
            externalHanaView: s['external_hana_view'] as boolean | undefined,
            logReadAccess: s['log_read_access'] as boolean | undefined,
            odata: s['odata'] as boolean | undefined,
            label: s['label'] as string | undefined,
          };
          // Remove undefined keys so applied output is clean
          (Object.keys(settings) as Array<keyof AdsoSettings>).forEach(
            (k) => settings[k] === undefined && delete settings[k]
          );
          settings.transport = args?.transport as string | undefined;
          text = await bwUpdateAdsoSettings(client, args?.adso_name as string, settings);
        } else if (args?.action === 'manage_keys') {
          text = await bwUpdateAdsoManageKeys(
            client,
            args?.adso_name as string,
            (args?.key_fields as string[]) ?? [],
            args?.transport as string | undefined
          );
        } else if (args?.action === 'manage_partitions') {
          const p = (args?.partitioning ?? {}) as Record<string, unknown>;
          text = await bwUpdateAdsoPartitions(client, args?.adso_name as string, {
            field: p['field'] as string | undefined,
            ranges: p['ranges'] as PartitionSpec['ranges'],
            dynamic: p['dynamic'] as boolean | undefined,
            granularity: p['granularity'] as string | undefined,
            transport: args?.transport as string | undefined,
          });
        } else if (args?.action === 'add_pure_field') {
          const rawFields = (args?.fields as Array<Record<string, unknown>>) ?? [];
          const fieldDefs: FieldDef[] = rawFields.map((f) => ({
            name: f['name'] as string,
            label: f['label'] as string,
            dataType: f['data_type'] as string,
            length: f['length'] as number | undefined,
            precision: f['precision'] as number | undefined,
            scale: f['scale'] as number | undefined,
            aggregationBehavior: f['aggregation_behavior'] as string | undefined,
            isKey: f['is_key'] as boolean | undefined,
            dimension: f['dimension'] as string | undefined,
          }));
          text = await bwUpdateAdsoAddPureField(client, args?.adso_name as string, fieldDefs, args?.transport as string | undefined);
        } else if (args?.action === 'update_field_properties') {
          const p = (args?.properties ?? {}) as Record<string, unknown>;
          const fp: FieldProperties = {};
          if (p['sid_determination_mode'] !== undefined) fp.sidDeterminationMode = p['sid_determination_mode'] as FieldProperties['sidDeterminationMode'];
          if ('local_description' in p) fp.localDescription = p['local_description'] as string | null;
          if (p['aggregation_behavior'] !== undefined) fp.aggregationBehavior = p['aggregation_behavior'] as FieldProperties['aggregationBehavior'];
          if ('fixed_currency' in p) fp.fixedCurrency = p['fixed_currency'] as string | null;
          if ('fixed_unit' in p) fp.fixedUnit = p['fixed_unit'] as string | null;
          if ('unit_currency_field' in p) fp.unitCurrencyField = p['unit_currency_field'] as string | null;
          if (p['description'] !== undefined) fp.description = p['description'] as string;
          if (p['dimension'] !== undefined) fp.dimension = p['dimension'] as string;
          fp.transport = args?.transport as string | undefined;
          text = await bwUpdateAdsoFieldProperties(
            client,
            args?.adso_name as string,
            args?.field_name as string,
            fp
          );
        } else if (args?.action === 'update_structure') {
          text = await bwUpdateAdsoStructure(client, args?.adso_name as string, {
            indexes: args?.indexes as AdsoStructureArgs['indexes'],
            hash_fields: args?.hash_fields as string[] | undefined,
            criteria: args?.criteria as AdsoStructureArgs['criteria'],
            field_groups: args?.field_groups as AdsoStructureArgs['field_groups'],
            change_fields: args?.change_fields as AdsoStructureArgs['change_fields'],
            initialize_fields: args?.initialize_fields as AdsoStructureArgs['initialize_fields'],
            transport: args?.transport as string | undefined,
          });
        } else {
          text = await bwUpdateAdso(
            client,
            args?.adso_name as string,
            args?.infoobject_name as string,
            (args?.action as 'add_field' | 'remove_field') ?? 'add_field',
            args?.transport as string | undefined,
            args?.dimension as string | undefined
          );
        }
        break;

      case 'bw_create_infoobject':
        text = await bwCreateInfoObject(client, {
          infoobject_type: args?.infoobject_type as 'CHA' | 'KYF' | 'UNI' | 'XXL' | undefined,
          unit_type: args?.unit_type as 'currency' | 'unit' | undefined,
          xxl_data_type: args?.xxl_data_type as string | undefined,
          mime_type: args?.mime_type as string | undefined,
          name: args?.name as string,
          info_area: args?.info_area as string,
          description: args?.description as string,
          data_type: args?.data_type as string | undefined,
          length: args?.length as number | undefined,
          conversion_routine: args?.conversion_routine as string | undefined,
          with_master_data: args?.with_master_data as boolean | undefined,
          with_texts: args?.with_texts as boolean | undefined,
          lower_case: args?.lower_case as boolean | undefined,
          referenced_infoobject: args?.referenced_infoobject as string | undefined,
          compound_infoobjects: args?.compound_infoobjects as string[] | undefined,
          object_specific_data_type: args?.object_specific_data_type as string | undefined,
          aggregation_type: args?.aggregation_type as string | undefined,
          fixed_unit: args?.fixed_unit as string | undefined,
          fixed_currency: args?.fixed_currency as string | undefined,
          unit_currency_infoobject: args?.unit_currency_infoobject as string | undefined,
          package: args?.package as string | undefined,
          transport: args?.transport as string | undefined,
        });
        break;

      case 'bw_create_infoarea':
        text = await bwCreateInfoArea(client, {
          name: args?.name as string,
          parent_info_area: args?.parent_info_area as string | undefined,
          description: args?.description as string | undefined,
          package: args?.package as string | undefined,
        });
        break;

      case 'bw_create_transformation':
        text = await bwCreateTransformation(client, {
          source_object_type: args?.source_object_type as string,
          source_object_name: args?.source_object_name as string,
          target_object_type: args?.target_object_type as string,
          target_object_name: args?.target_object_name as string,
          package: args?.package as string | undefined,
          source_system: args?.source_system as string | undefined,
          copy_from_transformation: args?.copy_from_transformation as string | undefined,
          source_object_subtype: args?.source_object_subtype as string | undefined,
          target_object_subtype: args?.target_object_subtype as string | undefined,
          transport: args?.transport as string | undefined,
          activate: args?.activate === true,
        });
        break;

      case 'bw_move_object':
        text = await bwMoveObject(client, {
          objectType: args?.object_type as string,
          objectName: args?.object_name as string,
          targetInfoArea: args?.target_info_area as string,
          position: args?.position as 'child' | 'before' | undefined,
        });
        break;

      case 'bw_change_package':
        text = await bwChangePackage(client, {
          objectName: args?.object_name as string,
          objectType: args?.object_type as string,
          package: args?.package as string,
          transport: args?.transport as string | undefined,
          sourceSystem: args?.source_system as string | undefined,
        });
        break;

      case 'bw_list_changeable_transports':
        text = await bwListChangeableTransports(client, {
          ownOnly: args?.own_only as boolean ?? true,
          modifiableOnly: args?.modifiable_only as boolean ?? true,
          includeObjects: args?.include_objects as boolean ?? false,
        });
        break;

      case 'bw_get_infoobject':
        text = await bwGetInfoObject(client, args?.infoobject_name as string);
        break;

      case 'bw_update_infoobject': {
        const rawAttrs = args?.attributes as Array<Record<string, unknown>> | undefined;
        const attrDefs: AttributeDef[] | undefined = rawAttrs?.map((a) => ({
          name: a['name'] as string,
          type: a['type'] as 'DIS' | 'NAV',
          timeDependent: a['time_dependent'] as boolean | undefined,
          displayInQuery: a['display_in_query'] as boolean | undefined,
          useTextOfOriginalCharacteristic: a['use_text_of_original_characteristic'] as boolean | undefined,
          navigationDescription: a['navigation_description'] as string | undefined,
          navigationShortDescription: a['navigation_short_description'] as string | undefined,
          authorizationRelevant: a['authorization_relevant'] as boolean | undefined,
          f4HelpOrder: a['f4_help_order'] as number | undefined,
        }));
        text = await bwUpdateInfoObject(client, {
          name: args?.name as string,
          attributes: attrDefs,
          description: args?.description as string | undefined,
          lower_case: args?.lower_case as boolean | undefined,
          fixed_unit: args?.fixed_unit as string | undefined,
          fixed_currency: args?.fixed_currency as string | undefined,
          unit_currency_infoobject: args?.unit_currency_infoobject as string | undefined,
          with_master_data: args?.with_master_data as boolean | undefined,
          with_texts: args?.with_texts as boolean | undefined,
          short_text: args?.short_text as boolean | undefined,
          medium_text: args?.medium_text as boolean | undefined,
          long_text: args?.long_text as boolean | undefined,
          extra_long_text: args?.extra_long_text as boolean | undefined,
          texts_language_dependent: args?.texts_language_dependent as boolean | undefined,
          texts_time_dependent: args?.texts_time_dependent as boolean | undefined,
          with_hierarchies: args?.with_hierarchies as boolean | undefined,
          hierarchy_version_dependent: args?.hierarchy_version_dependent as boolean | undefined,
          hierarchy_time_dependency: args?.hierarchy_time_dependency as 'none' | 'entire_hierarchy' | 'structure' | undefined,
          hierarchy_intervals: args?.hierarchy_intervals as boolean | undefined,
          hierarchy_reverse_sign: args?.hierarchy_reverse_sign as boolean | undefined,
          transport: args?.transport as string | undefined,
          aggregation: args?.aggregation as string | undefined,
          exception_aggregation: args?.exception_aggregation as string | undefined,
          exception_aggregation_reference: args?.exception_aggregation_reference as string | undefined,
          decimal_places: args?.decimal_places as number | 'default' | undefined,
          display_scaling: args?.display_scaling as number | 'default' | undefined,
          data_type: args?.data_type as string | undefined,
          key_figure_type: args?.key_figure_type as string | undefined,
          high_precision: args?.high_precision as boolean | undefined,
          length: args?.length as number | undefined,
          output_length: args?.output_length as number | undefined,
          conversion_routine: args?.conversion_routine as string | undefined,
          high_cardinality: args?.high_cardinality as boolean | undefined,
          authorization_relevant: args?.authorization_relevant as boolean | undefined,
          attribute_only: args?.attribute_only as boolean | undefined,
          usable_as_infoprovider: args?.usable_as_infoprovider as boolean | undefined,
          xxl_attributes: args?.xxl_attributes as string[] | undefined,
          compound_infoobjects: args?.compound_infoobjects as string[] | undefined,
          display: args?.display as string | undefined,
          filter_values_query_definition: args?.filter_values_query_definition as string | undefined,
          filter_values_query_execution: args?.filter_values_query_execution as string | undefined,
          filter_value_display: args?.filter_value_display as string | undefined,
        });
        break;
      }

      case 'bw_get_transformation':
        text = await bwGetTransformation(
          client,
          args?.transformation_name as string,
          args?.format as 'text' | 'raw' | undefined ?? 'text',
        );
        break;

      case 'bw_update_transformation':
        text = await bwUpdateTransformation(
          client,
          args?.transformation_name as string,
          args?.source_field as string | undefined,
          args?.target_infoobject as string,
          (args?.rule_type as 'direct' | 'time' | 'routine' | 'formula' | 'constant' | 'lookup' | 'no_update' | 'odq_mode' | undefined) ?? 'direct',
          args?.formula as string | undefined,
          args?.constant_value as string | undefined,
          args?.lookup_object as string | undefined,
          args?.lookup_object_type as string | undefined,
          args?.transport as string | undefined,
          args?.additional_source_fields as string[] | undefined,
          args?.unit_source_field as string | undefined,
          args?.conversion as RuleConversion | undefined,
          args?.aggregation as string | undefined,
          args?.rule_type !== undefined,
          args?.lookup_key_mapping as Record<string, string> | undefined,
          {
            time_dependency: args?.lookup_time_dependency as LookupOptions['time_dependency'],
            time_value: args?.lookup_time_value as string | undefined,
            error_handling: args?.lookup_error_handling as LookupOptions['error_handling'],
            error_constant: args?.lookup_error_constant as string | undefined,
          },
          args?.rule_group as string | undefined,
        );
        break;

      case 'bw_update_transformation_rule_group':
        text = await bwManageTransformationRuleGroup(client, args as unknown as RuleGroupArgs);
        break;

      case 'bw_update_transformation_settings':
        text = await bwUpdateTransformationSettings(client, args as unknown as TransformationSettingsArgs);
        break;

      case 'bw_delete_transformation_routine':
        text = await bwDeleteTransformationRoutine(
          client,
          args?.transformation_name as string,
          args?.routine_type as 'start' | 'end' | 'expert'
        );
        break;

      case 'bw_set_transformation_routine':
        text = await bwSetTransformationRoutine(
          client,
          args?.transformation_name as string,
          args?.routine_type as 'start' | 'end' | 'expert',
          args?.transport as string | undefined
        );
        break;

      case 'bw_set_transformation_expert_routine':
        text = await bwSetTransformationExpertRoutine(
          client,
          args?.transformation_name as string,
          args?.source as string | undefined,
          (args?.routine_type as 'start' | 'end' | 'expert' | undefined) ?? 'expert',
          args?.transport as string | undefined,
          args?.class_name as string | undefined,
          args?.method_name as string | undefined,
        );
        break;

      case 'bw_set_transformation_routine_fields':
        text = await bwSetTransformationRoutineFields(
          client,
          args?.transformation_name as string,
          args?.fields as string[] | undefined,
          args?.exclude_fields as string[] | undefined,
          args?.transport as string | undefined,
          (args?.routine_type as 'start' | 'end' | undefined) ?? 'end',
        );
        break;

      case 'bw_set_transformation_runtime':
        text = await bwSetTransformationRuntime(
          client,
          args?.transformation_name as string,
          args?.runtime as 'hana' | 'abap',
          args?.transport as string | undefined
        );
        break;

      case 'bw_check':
        text = await bwCheck(
          client,
          args?.object_type as string,
          args?.object_name as string,
          args?.source_system as string | undefined
        );
        break;

      case 'bw_activate':
        text = await bwActivate(
          client,
          args?.object_type as string,
          args?.object_name as string,
          args?.lock_handle as string,
          args?.transport as string | undefined,
          args?.source_system as string | undefined
        );
        break;

      case 'bw_delete':
        text = await bwDelete(
          client,
          args?.object_type as string,
          args?.object_name as string,
          args?.source_system as string | undefined,
        );
        break;

      case 'bw_unlock': {
        const unlockType = (args?.object_type as string) ?? '';
        const unlockName = args?.object_name as string;
        // DTPs use the DTP-framework enqueue (RSBKDTP); client.unlock treats dtpa as
        // no-op, so route it to the explicit action=unlock endpoint.
        if (unlockType.toLowerCase() === 'dtpa') {
          await bwUnlockDtp(client, unlockName);
        } else {
          await client.unlock(unlockType, unlockName);
        }
        text = JSON.stringify({ success: true, message: `Lock on ${unlockType.toUpperCase()} '${unlockName}' released.` });
        break;
      }

      case 'bw_get_infosource':
        text = await bwGetInfosource(client, args?.name as string);
        break;

      case 'bw_get_infoarea':
        text = await bwGetInfoarea(client, args?.name as string);
        break;

      case 'bw_create_infosource':
        text = await bwCreateInfosource(
          client,
          args?.name as string,
          args?.description as string,
          args?.info_area as string,
          (args?.package as string) ?? '$TMP',
          args?.copy_from_object_name as string | undefined,
          args?.copy_from_object_type as string | undefined,
          args?.copy_from_object_sub_type as string | undefined,
          args?.copy_from_source_system as string | undefined
        );
        break;

      case 'bw_update_infosource': {
        const str = (v: unknown): string | undefined => (v === undefined || v === null ? undefined : String(v));
        const num = (v: unknown): number | undefined => (v === undefined || v === null ? undefined : Number(v));
        const rawFields = args?.fields as Array<Record<string, unknown>> | undefined;
        const fieldDefs: InfosourceField[] | undefined = rawFields?.map((f) => ({
          name: str(f['name']),
          infoObjectName: str(f['infoobject_name']),
          type: str(f['type']),
          length: num(f['length']),
          precision: num(f['precision']),
          scale: num(f['scale']),
          label: str(f['label']),
          isKey: f['is_key'] as boolean | undefined,
          conversionRoutine: str(f['conversion_routine']),
          unitField: str(f['unit_field']),
        }));
        const rawChanges = args?.change_fields as Array<Record<string, unknown>> | undefined;
        text = await bwUpdateInfosource(client, args?.name as string, {
          description: args?.description as string | undefined,
          aggregation: args?.aggregation as boolean | undefined,
          datastoreLike: args?.datastore_like as boolean | undefined,
          fields: fieldDefs,
          changeFields: rawChanges?.map((f) => ({
            name: String(f['name']),
            newName: str(f['new_name']),
            label: str(f['label']),
            type: str(f['type']),
            length: num(f['length']),
            precision: num(f['precision']),
            scale: num(f['scale']),
            conversionRoutine: str(f['conversion_routine']),
            unitField: str(f['unit_field']),
            infoObjectName: str(f['infoobject_name']),
          })),
          removeFields: args?.remove_fields as string[] | undefined,
          keyFields: args?.key_fields as string[] | undefined,
          fieldOrder: args?.field_order as string[] | undefined,
          transport: args?.transport as string | undefined,
        });
        break;
      }

      case 'bw_get_dtps':
        text = await bwGetDtps(
          client,
          args?.object_type as string,
          args?.object_name as string
        );
        break;

      case 'bw_get_dtp':
        text = await bwGetDtp(client, args?.dtp_name as string, (args?.format as 'text' | 'raw') ?? 'text');
        break;

      case 'bw_get_process_chain':
        text = await bwGetProcessChain(
          client,
          args?.chain_name as string,
          args?.format as 'text' | 'raw' | undefined ?? 'text',
          args?.include_variant_details !== false,
        );
        break;

      case 'bw_get_process_variant':
        text = await bwGetProcessVariant(
          client,
          args?.process_type as string,
          args?.variant_name as string,
          args?.format as 'text' | 'raw' | undefined ?? 'text',
        );
        break;

      case 'bw_get_program_variant':
        text = await bwGetProgramVariant(
          client,
          args?.program as string,
          args?.report_variant as string | undefined,
          args?.format as 'text' | 'raw' | undefined ?? 'text',
        );
        break;

      case 'bw_list_requests':
        text = await bwListRequests(
          client,
          args?.target as string,
          args?.target_type as string | undefined ?? 'ADSO',
          args?.storage as string | undefined ??
            defaultRequestStorages(args?.target_type as string | undefined ?? 'ADSO'),
          args?.status as string | undefined ?? 'N,GG,GR,YG,RR,YR,RG,U,Y,X',
          args?.top as number | undefined ?? 3,
          args?.created_from as string | undefined,
        );
        break;

      case 'bw_get_request':
        text = await bwGetRequest(
          client,
          args?.request_tsn as string,
          args?.storage as string | undefined ?? 'AQ',
          args?.format as 'text' | 'raw' | undefined ?? 'text',
        );
        break;

      case 'bw_activate_request':
        text = await bwActivateRequest(
          args?.request_tsn as string,
          args?.storage as string | undefined ?? 'AQ',
        );
        break;

      case 'bw_delete_request':
        text = await bwDeleteRequest(
          client,
          args?.request_tsn as string | undefined,
          args?.storage as string | undefined ?? 'AQ',
          args?.target as string | undefined,
          args?.target_type as string | undefined ?? 'ADSO',
          args?.all_requests as boolean | undefined ?? false,
        );
        break;

      case 'bw_set_adso_planning_mode':
        text = await bwSetAdsoPlanningMode(
          args?.adso_name as string,
          args?.mode as PlanningMode,
        );
        break;

      case 'bw_delete_adso_data_all':
        text = await bwDeleteAdsoDataAll(args?.adso_name as string, {
          confirm: args?.confirm as boolean | undefined,
          deleteArchive: args?.delete_archive as boolean | undefined,
        });
        break;

      case 'bw_delete_adso_data_selective':
        text = await bwDeleteAdsoDataSelective(
          args?.adso_name as string,
          args?.conditions as SelectiveDeletionCondition[],
          {
            simulate: args?.simulate as boolean | undefined,
            propagateDeletion: args?.propagate_deletion as boolean | undefined,
            forceDeletion: args?.force_deletion as boolean | undefined,
            jobName: args?.job_name as string | undefined,
          },
        );
        break;

      case 'bw_list_remodeling_requests':
        text = await bwListRemodelingRequests(
          client,
          args?.info_provider as string | undefined,
          args?.status as string | undefined,
          args?.top as number | undefined ?? 20,
        );
        break;

      case 'bw_get_remodeling_request':
        text = await bwGetRemodelingRequest(
          client,
          args?.info_provider as string,
          args?.remodeling_rule as string,
          args?.request_number as string | undefined,
          args?.include_log as boolean | undefined ?? true,
          args?.format as 'text' | 'raw' | undefined ?? 'text',
        );
        break;

      case 'bw_run_remodeling':
        text = await bwRunRemodeling(
          client,
          args?.action as RemodelingAction | undefined ?? 'execute',
          args?.info_provider as string,
          args?.remodeling_rule as string,
          args?.request_number as string | undefined,
          args?.start as string | undefined ?? 'immediate',
        );
        break;

      case 'bw_create_dtp':
        text = await bwCreateDtp(client, {
          trfn_name: args?.trfn_name as string | undefined,
          trfn_name_2: args?.trfn_name_2 as string | undefined,
          trfn_names: args?.trfn_names as string[] | undefined,
          source_name: args?.source_name as string,
          source_type: args?.source_type as string,
          source_system: args?.source_system as string | undefined,
          target_name: args?.target_name as string,
          target_type: args?.target_type as string,
          target_object_subtype: args?.target_object_subtype as string | undefined,
          description: args?.description as string | undefined,
          package: args?.package as string | undefined,
          filter_field: args?.filter_field as string | undefined,
          filter_value: args?.filter_value as string | undefined,
          filter_excluding: args?.filter_excluding as boolean | undefined,
          filter_selections: args?.filter_selections as DtpFilterSelectionInput[] | undefined,
        });
        break;

      case 'bw_run_dtp':
        text = await bwRunDtp(args?.dtp_name as string);
        break;

      case 'bw_set_dtp_filter_routine':
        text = await bwSetDtpFilterRoutine(client, {
          dtp_name: args?.dtp_name as string,
          field_name: args?.field_name as string,
          routine_code: args?.routine_code as string,
          global_code: args?.global_code as string | undefined,
        });
        break;

      case 'bw_update_dtp':
        text = await bwUpdateDtp(client, {
          dtp_name: args?.dtp_name as string,
          description: args?.description as string | undefined,
          filter_field: args?.filter_field as string | undefined,
          filter_value: args?.filter_value as string | undefined,
          filter_excluding: args?.filter_excluding as boolean | undefined,
          filter_selections: args?.filter_selections as DtpFilterSelectionInput[] | undefined,
          filter_clear_fields: args?.filter_clear_fields as string | undefined,
          extraction_mode: args?.extraction_mode as 'full' | 'delta' | undefined,
          semantic_group_fields: args?.semantic_group_fields as string | undefined,
          package_size: args?.package_size as number | undefined,
          parallel_extraction: args?.parallel_extraction as boolean | undefined,
          technical_request_status: args?.technical_request_status as 'green' | 'red' | undefined,
          overall_request_status: args?.overall_request_status as 'automatic' | 'manual' | undefined,
          repeat_red_requests_in_process_chain: args?.repeat_red_requests_in_process_chain as boolean | undefined,
          extract_all_green_requests: args?.extract_all_green_requests as boolean | undefined,
          retrieve_until_no_more_new_data: args?.retrieve_until_no_more_new_data as boolean | undefined,
          get_all_new_data_request_by_request: args?.get_all_new_data_request_by_request as boolean | undefined,
          delta_init_without_data: args?.delta_init_without_data as boolean | undefined,
          only_retrieve_last_request: args?.only_retrieve_last_request as boolean | undefined,
          only_get_delta_once: args?.only_get_delta_once as boolean | undefined,
          request_handling: args?.request_handling as UpdateDtpArgs['request_handling'],
          number_of_errors_per_package: args?.number_of_errors_per_package as number | undefined,
          track_records: args?.track_records as boolean | undefined,
          hana_execution: args?.hana_execution as boolean | undefined,
          level_of_detail: args?.level_of_detail as UpdateDtpArgs['level_of_detail'],
          parallel_processes: args?.parallel_processes as number | undefined,
          batch_class: args?.batch_class as UpdateDtpArgs['batch_class'],
          server_type: args?.server_type as UpdateDtpArgs['server_type'],
          server_name: args?.server_name as string | undefined,
          transport: args?.transport as string | undefined,
          transport_lock_holder: args?.transport_lock_holder as string | undefined,
        });
        break;

      case 'bw_get_push_schema':
        text = await bwGetPushSchema(client, args?.adso_name as string);
        break;

      case 'bw_get_hierarchy':
        text = await bwGetHierarchy(client, {
          characteristic: args?.characteristic as string,
          hierarchy_name: args?.hierarchy_name as string | undefined,
          version: args?.version as 'A' | 'M' | undefined,
          format: args?.format as 'text' | 'raw' | undefined,
        });
        break;

      case 'bw_create_hierarchy':
        text = await bwCreateHierarchy(client, {
          characteristic: args?.characteristic as string,
          hierarchy_name: args?.hierarchy_name as string,
          description: args?.description as string,
          nodes: args?.nodes as HierarchyNodeInput[],
          activate: args?.activate as boolean | undefined,
        });
        break;

      case 'bw_update_hierarchy':
        text = await bwUpdateHierarchy(client, {
          characteristic: args?.characteristic as string,
          hierarchy_name: args?.hierarchy_name as string,
          description: args?.description as string | undefined,
          nodes: args?.nodes as HierarchyNodeInput[] | undefined,
          activate: args?.activate as boolean | undefined,
        });
        break;

      case 'bw_delete_hierarchy':
        text = await bwDeleteHierarchy(client, {
          characteristic: args?.characteristic as string,
          hierarchy_name: args?.hierarchy_name as string,
          version: args?.version as 'A' | 'M' | undefined,
        });
        break;

      case 'bw_push_data':
        text = await bwPushData(
          client,
          args?.adso_name as string,
          args?.records as object[],
          (args?.mode as string) ?? 'one_step'
        );
        break;

      case 'bw_get_query':
        text = await bwGetQuery(
          args?.query_name as string,
          (args?.format as 'text' | 'raw') ?? 'text'
        );
        break;

      case 'bw_create_query':
        text = await bwCreateQuery(client, {
          query_name: args?.query_name as string,
          infoprovider: args?.infoprovider as string | undefined,
          description: args?.description as string | undefined,
          copy_from: args?.copy_from as string | undefined,
          package: args?.package as string | undefined,
          transport: args?.transport as string | undefined,
        });
        break;

      case 'bw_get_variable':
        text = await bwGetVariable(
          client,
          args?.variable_name as string,
          (args?.format as 'text' | 'raw') ?? 'text'
        );
        break;

      case 'bw_update_variable':
        text = await bwUpdateVariable(client, args as unknown as UpdateVariableArgs);
        break;

      case 'bw_create_variable':
        text = await bwCreateVariable(client, {
          variable_name: args?.variable_name as string,
          iobj_name: args?.iobj_name as string | undefined,
          description: args?.description as string,
          development_class: args?.development_class as string | undefined,
          ready_for_input: args?.ready_for_input as boolean | undefined,
          reusable: args?.reusable as boolean | undefined,
          represents: args?.represents as 'Interval' | 'SingleValue' | 'SeveralSingleValues' | 'SelectionOption' | undefined,
          processing_type: args?.processing_type as 'UserEntry' | 'CustomerExit' | 'Authorization' | 'ReplacementPath' | undefined,
          variable_type: args?.variable_type as 'CharacteristicValue' | 'Hierarchy' | 'HierarchyNodes' | 'Formula' | 'Text' | undefined,
          replacement_type: args?.replacement_type as 'Key' | 'ExternalCharacteristic' | 'Name' | undefined,
          replacement_interval: args?.replacement_interval as 'FromValue' | 'ToValue' | 'Difference' | undefined,
          offset_start: args?.offset_start as number | undefined,
          offset_length: args?.offset_length as number | undefined,
          replacement_variable: args?.replacement_variable as string | undefined,
          replacement_attribute: args?.replacement_attribute as string | undefined,
          dimension: args?.dimension as FormulaDimension | undefined,
          default_value: args?.default_value as number | undefined,
          default_values: args?.default_values as VariableDefaultValue[] | undefined,
          default_hierarchy: args?.default_hierarchy as string | undefined,
          default_node: args?.default_node as VariableDefaultNode | undefined,
          unit: args?.unit as string | undefined,
          currency: args?.currency as string | undefined,
          input_type: args?.input_type as 'Optional' | 'MandatoryWithInitial' | 'MandatoryWithoutInitial' | undefined,
          master_language: args?.master_language as string | undefined,
          package: args?.package as string | undefined,
          transport: args?.transport as string | undefined,
        });
        break;

      case 'bw_update_query_layout':
        text = await bwUpdateQueryLayout(client, {
          query_name: args?.query_name as string,
          operations: args?.operations as LayoutOperation[],
          transport: args?.transport as string | undefined,
        });
        break;

      case 'bw_update_query_filter':
        text = await bwUpdateQueryFilter(client, {
          query_name: args?.query_name as string,
          operations: args?.operations as FilterOperation[],
          transport: args?.transport as string | undefined,
        });
        break;

      case 'bw_update_query_key_figures':
        text = await bwUpdateQueryKeyFigures(client, {
          query_name: args?.query_name as string,
          structure_target: args?.structure_target as 'rows' | 'columns' | undefined,
          structure: args?.structure as 'key_figures' | 'characteristics' | undefined,
          operations: args?.operations as KeyFigureOperation[],
          transport: args?.transport as string | undefined,
        });
        break;

      case 'bw_update_query_settings':
        text = await bwUpdateQuerySettings(client, args as unknown as UpdateQuerySettingsArgs);
        break;

      case 'bw_update_query_cells':
        text = await bwUpdateQueryCells(client, args as unknown as UpdateQueryCellsArgs);
        break;

      case 'bw_copy_query_component':
        text = await bwCopyQueryComponent(client, args as unknown as CopyComponentArgs);
        break;
      case 'bw_generate_query':
        text = await bwGenerateQuery(client, args as unknown as GenerateQueryArgs);
        break;

      case 'bw_update_query_exceptions':
        text = await bwUpdateQueryExceptions(client, args as unknown as UpdateQueryExceptionsArgs);
        break;
      case 'bw_update_query_conditions':
        text = await bwUpdateQueryConditions(client, args as unknown as UpdateQueryConditionsArgs);
        break;

      case 'bw_update_query_characteristic':
        text = await bwUpdateQueryCharacteristic(client, args as unknown as UpdateQueryCharacteristicArgs);
        break;

      case 'bw_list_contents':
        text = await bwListContents(client, args?.path as string);
        break;

      case 'bw_read_metadata_tables':
        text = await bwReadMetadataTables(
          client,
          args?.object_type as string,
          args?.object_name as string,
        );
        break;

      case 'bw_system_profile':
        text = await bwSystemProfile(client, TOOL_DEFINITIONS.map((t) => t.name));
        break;

      case 'bw_list_source_systems':
        text = await bwListSourceSystems(client, args?.source_system_type as string | undefined);
        break;

      case 'bw_list_datasources':
        text = await bwListDatasources(
          client,
          args?.source_system as string,
          args?.format as 'text' | 'raw' | undefined ?? 'text',
          args?.apco_path_filter as string | undefined,
        );
        break;

      case 'bw_get_source_system':
        text = await bwGetSourceSystem(client, args?.source_system as string);
        break;

      case 'bw_get_datasource':
        text = await bwGetDatasource(
          client,
          args?.datasource_name as string,
          args?.source_system as string,
          args?.format as 'text' | 'raw' | undefined ?? 'text',
        );
        break;

      case 'bw_change_datasource_delta':
        text = await bwChangeDatasourceDelta(client, {
          datasourceName: args?.datasource_name as string,
          sourceSystem: args?.source_system as string,
          deltaProcess: args?.delta_process as string,
        });
        break;

      case 'bw_set_datasource_fields':
        text = await bwSetDatasourceFields(client, {
          datasourceName: args?.datasource_name as string,
          sourceSystem: args?.source_system as string,
          fields: args?.fields as Array<{ name: string; transfer: boolean }> | undefined,
          languageField: args?.language_field as string | undefined,
          transport: args?.transport as string | undefined,
        });
        break;

      case 'bw_preview_datasource':
        text = await bwPreviewDatasource(
          client,
          args?.datasource_name as string,
          args?.source_system as string,
          (args?.records as number | undefined) ?? 20,
        );
        break;

      case 'bw_list_remote_entities':
        text = await bwListRemoteEntities(
          client,
          args?.source_system as string,
          (args?.search_pattern as string | undefined) ?? '*',
          (args?.result_size as number | undefined) ?? 200,
        );
        break;

      case 'bw_replicate_datasource':
        text = await bwReplicateDatasource(client, {
          datasourceName: args?.datasource_name as string,
          sourceSystem: args?.source_system as string,
          checkOnly: args?.check_only as boolean | undefined,
          activate: args?.activate as boolean | undefined,
          transport: args?.transport as string | undefined,
        });
        break;

      case 'bw_create_datasource':
        text = await bwCreateDatasource(
          client,
          args?.datasource_name as string,
          args?.source_system as string,
          args?.application_component as string,
          args?.hana_entity as string | undefined,
          args?.description as string | undefined,
          args?.odp_name as string | undefined,
        );
        break;

      case 'bw_get_composite_provider':
        selectNode(args?.node as string | undefined);
        text = await bwGetCompositeProvider(client, args?.composite_provider_name as string);
        break;

      case 'bw_update_composite_provider': {
        const cpName = args?.composite_provider_name as string;
        const cpAction = (args?.action as string | undefined) ?? 'add_field';
        selectNode(args?.node as string | undefined);
        const cpTransport = args?.transport as string | undefined;
        const cpMappings = parseFieldMappings(args?.mappings);
        const cpDefaults = {
          nameUsage: args?.name_usage as NameUsage | undefined,
          dimension: args?.dimension as string | undefined,
        };

        switch (cpAction) {
          case 'add_field':
          case 'remove_field':
            text = await bwUpdateCompositeProvider(
              client,
              cpName,
              args?.info_object_name as string,
              cpAction as CompositeProviderFieldAction,
              args?.source_providers as string | undefined,
              cpTransport,
              cpDefaults,
            );
            break;
          case 'update_fields':
            text = await bwUpdateCompositeProviderFields(
              client,
              cpName,
              ((args?.info_object_name as string | undefined) ?? '').split(',').map((f) => f.trim()).filter(Boolean),
              {
                ...cpDefaults,
                description: args?.field_description as string | undefined,
                newName: args?.new_field_name as string | undefined,
                transport: cpTransport,
              },
            );
            break;
          case 'update_filter':
            text = await bwUpdateCompositeProviderFilter(client, cpName, args?.filter_expression as string | undefined, cpTransport);
            break;
          case 'update_temporal_join':
            text = await bwUpdateCompositeProviderTemporalJoin(client, cpName, {
              enabled: args?.temporal_join as boolean | undefined,
              inputAlias: args?.input_alias as string | undefined,
              timeDependentFields: args?.time_dependent_fields as boolean | undefined,
              validFromField: args?.valid_from_field as string | undefined,
              validToField: args?.valid_to_field as string | undefined,
              keyDateField: args?.key_date_field as string | undefined,
              transport: cpTransport,
            });
            break;
          case 'update_group':
            text = await bwUpdateCompositeProviderGroup(client, cpName, args?.dimension as string, {
              label: args?.label as string | undefined,
              newName: args?.new_dimension_name as string | undefined,
              transport: cpTransport,
            });
            break;
          case 'update_navigation_attributes':
            text = await bwUpdateCompositeProviderNavigationAttributes(
              client,
              cpName,
              args?.info_object_name as string,
              (args?.navigation_attributes as string[] | undefined) ?? [],
              { enabled: args?.enabled as boolean | undefined, transport: cpTransport },
            );
            break;
          case 'add_input':
            text = await bwUpdateCompositeProviderInput(client, cpName, 'add_input', {
              input: {
                providerName: args?.provider_name as string,
                providerType: (args?.provider_type as string | undefined) ?? 'ADSO',
                mappings: cpMappings,
              },
              transport: cpTransport,
              defaults: cpDefaults,
            });
            break;
          case 'remove_input':
            text = await bwUpdateCompositeProviderInput(client, cpName, 'remove_input', {
              inputAlias: args?.input_alias as string,
              transport: cpTransport,
            });
            break;
          case 'insert_node':
            text = await bwInsertCompositeProviderNode(client, cpName, {
              nodeType: args?.node_type as string | undefined,
              inputAlias: args?.input_alias as string | undefined,
              providerName: args?.provider_name as string | undefined,
              providerType: args?.provider_type as string | undefined,
              transport: cpTransport,
            });
            break;
          case 'remove_node':
            text = await bwRemoveCompositeProviderNode(client, cpName, args?.node as string | undefined, cpTransport);
            break;
          case 'replace_input':
            text = await bwReplaceCompositeProviderInput(client, cpName, args?.input_alias as string, {
              providerName: args?.provider_name as string,
              providerType: (args?.provider_type as string | undefined) ?? 'ADSO',
            }, cpTransport);
            break;
          case 'update_mapping':
            text = await bwUpdateCompositeProviderMapping(
              client,
              cpName,
              args?.input_alias as string,
              cpMappings,
              cpTransport,
              cpDefaults,
            );
            break;
          case 'update_join':
            text = await bwUpdateCompositeProviderJoin(
              client,
              cpName,
              args?.left_alias as string,
              args?.right_alias as string,
              (args?.key_pairs as Array<{ left: string; right: string; operator?: string }> | undefined) ?? [],
              {
                joinType: args?.join_type as string | undefined,
                cardinality: args?.cardinality as string | undefined,
                transport: cpTransport,
              },
            );
            break;
          case 'remove_join':
            text = await bwRemoveCompositeProviderJoin(
              client,
              cpName,
              args?.left_alias as string,
              args?.right_alias as string,
              cpTransport,
            );
            break;
          case 'update_settings':
            text = await bwUpdateCompositeProviderSettings(client, cpName, {
              label: args?.label as string | undefined,
              stackable: args?.stackable as boolean | undefined,
              defaultNode: args?.default_node as string | undefined,
              aggregationBehaviour: args?.aggregation_behaviour as string | undefined,
              transport: cpTransport,
            });
            break;
          default:
            throw new Error(`Unknown action '${cpAction}' for bw_update_composite_provider.`);
        }
        if (scopeNotes().length) {
          try {
            text = JSON.stringify({ ...JSON.parse(text), node_above: scopeNotes() });
          } catch { /* a result that is not JSON stays as it is */ }
        }
        break;
      }

      case 'bw_create_composite_provider':
        text = await bwCreateCompositeProvider(client, args?.composite_provider_name as string, {
          label: args?.label as string,
          infoArea: args?.info_area as string,
          viewType: args?.view_type as 'Join' | 'Union' | undefined,
          package: args?.package as string | undefined,
          stackable: args?.stackable as boolean | undefined,
          copyFrom: args?.copy_from as string | undefined,
          inputs: ((args?.inputs as Array<Record<string, string>> | undefined) ?? []).map((i) => ({
            providerName: i.provider_name,
            providerType: i.provider_type ?? 'ADSO',
          })),
        });
        break;

      case 'bw_get_ckf':
        text = await bwGetCkf(client, args?.component_name as string);
        break;

      case 'bw_get_rkf':
        text = await bwGetRkf(client, args?.component_name as string);
        break;

      case 'bw_get_structure':
        text = await bwGetStructure(client, args?.component_name as string);
        break;

      case 'bw_get_key_figure_folders':
        text = await bwGetKeyFigureFolders(client, args?.provider_name as string);
        break;

      case 'bw_update_key_figure_folders':
        text = await bwUpdateKeyFigureFolders(client, args as unknown as UpdateKeyFigureFoldersArgs);
        break;

      case 'bw_create_rkf':
        text = await bwCreateRkf(client, args as unknown as CreateRkfArgs);
        break;

      case 'bw_create_ckf':
        text = await bwCreateCkf(client, args as unknown as CreateCkfArgs);
        break;

      case 'bw_update_ckf':
        text = await bwUpdateCkf(client, args as unknown as UpdateCkfArgs);
        break;

      case 'bw_update_rkf':
        text = await bwUpdateRkf(client, args as unknown as UpdateRkfArgs);
        break;

      case 'bw_create_structure':
        text = await bwCreateStructure(client, args as unknown as CreateStructureArgs);
        break;

      case 'bw_update_structure':
        text = await bwUpdateStructure(client, args as unknown as UpdateStructureArgs);
        break;

      case 'bw_query_data': {
        const rawState = args?.state as { infoObjects: Array<Record<string, unknown>> } | undefined;
        const state = rawState
          ? {
              infoObjects: rawState.infoObjects.map((io): InfoObjectState => ({
                name: io['name'] as string,
                id: io['id'] as string,
                axis: io['axis'] as string,
                hierarchy: io['hierarchy'] as InfoObjectState['hierarchy'],
                filterValues: io['filterValues'] as InfoObjectState['filterValues'],
              })),
            }
          : undefined;
        const rawVars = args?.variables as Array<Record<string, unknown>> | undefined;
        const variables = rawVars?.map((v): VariableInput => ({
          name: v['name'] as string,
          id: v['id'] as string,
          txt: v['txt'] as string | undefined,
          altName: v['altName'] as string | undefined,
          type: v['type'] as string | undefined,
          inputEnabled: v['inputEnabled'] as boolean | undefined,
          mandatory: v['mandatory'] as boolean | undefined,
          iobj: v['iobj'] as string | undefined,
          values: v['values'] as VariableInput['values'],
        }));
        const rawDrillOps = args?.drill_operations as Array<Record<string, unknown>> | undefined;
        const drillOperations = rawDrillOps?.map((op): DrillOperation => ({
          axis: op['axis'] as 'ROWS' | 'COLUMNS',
          drill_state: op['drill_state'] as 3 | 2,
          tuple_idx: op['tuple_idx'] as number,
          element_idx: op['element_idx'] as number,
        }));
        text = await bwQueryData(
          client,
          args?.comp_id as string,
          (args?.is_provider as boolean) ?? false,
          (args?.format as 'text' | 'raw') ?? 'text',
          state,
          variables,
          (args?.from_row as number) ?? 0,
          (args?.to_row as number) ?? 1000,
          drillOperations,
          (args?.with_statistics as boolean) ?? false,
        );
        break;
      }

      case 'bw_query_statistics':
        text = await bwQueryStatistics(client, {
          query_name: args?.query_name as string | undefined,
          provider: args?.provider as string | undefined,
          step_uid: args?.step_uid as string | undefined,
          from: args?.from as string | undefined,
          to: args?.to as string | undefined,
          hours: args?.hours as number | undefined,
          slowest: args?.slowest as number | undefined,
        });
        break;

      case 'bw_list_afo_workbooks':
        text = await bwListAfoWorkbooks(client, {
          name: args?.name as string | undefined,
          role: args?.role as string | undefined,
          used_object: args?.used_object as string | undefined,
          user: args?.user as string | undefined,
          changed_from: args?.changed_from as string | undefined,
          changed_to: args?.changed_to as string | undefined,
          max_results: args?.max_results as number | undefined,
        });
        break;

      case 'bw_get_afo_workbook':
        text = await bwGetAfoWorkbook(
          client,
          {
            name: args?.name as string,
            save_path: args?.save_path as string | undefined,
            overwrite: args?.overwrite as boolean | undefined,
            include_content: args?.include_content as boolean | undefined,
          },
          // Under the HTTP transport a request client is active; only stdio runs on the caller's machine.
          currentClient() === undefined,
        );
        break;

      case 'bw_save_afo_workbook':
        text = await bwSaveAfoWorkbook(
          client,
          {
            name: args?.name as string,
            file_path: args?.file_path as string | undefined,
            content_base64: args?.content_base64 as string | undefined,
            description: args?.description as string | undefined,
            overwrite: args?.overwrite as boolean | undefined,
            role: args?.role as string | undefined,
            folder: args?.folder as string | undefined,
          },
          currentClient() === undefined,
        );
        break;

      case 'bw_get_filter_values':
        text = await bwGetFilterValues(
          client,
          args?.characteristic_name as string,
          args?.search_string as string,
          args?.info_provider as string | undefined,
          (args?.max_rows as number) ?? 201
        );
        break;

      case 'bw_get_roles':
        text = await bwGetRoles(
          client,
          args?.role_filter as string | undefined
        );
        break;

      case 'bw_get_query_roles':
        text = await bwGetQueryRoles(
          client,
          args?.query_name as string
        );
        break;

      case 'bw_check_query_component':
        text = await bwCheckQueryComponent(client, args as unknown as Parameters<typeof bwCheckQueryComponent>[1]);
        break;

      case 'bw_set_query_roles':
        text = await bwSetQueryRoles(
          client,
          args?.query_name as string,
          args?.action as 'add' | 'remove',
          args?.target_name as string,
          args?.target_type as 'role' | 'folder',
          args?.parent_role_name as string | undefined
        );
        break;

      case 'bw_get_role_queries':
        text = await bwGetRoleQueries(
          client,
          args?.role_name as string | undefined
        );
        break;

      case 'bw_get_dataflow':
        text = await bwGetDataflow(
          client,
          args?.object_name as string,
          args?.object_type as string,
          args?.source_system as string | undefined,
          (args?.direction as 'upwards' | 'downwards' | 'both') ?? 'both',
          (args?.levels as number) ?? -1,
          (args?.format as 'text' | 'raw') ?? 'text',
        );
        break;

      case 'bw_get_open_hub':
        text = await bwGetOpenHub(client, args?.open_hub_name as string);
        break;

      case 'bw_create_open_hub': {
        const options: OpenHubCreateOptions = {
          description: args?.description as string,
          infoArea: args?.info_area as string,
          pkg: args?.package as string | undefined,
          destinationType: ((args?.destination_type as string | undefined) ?? 'TAB') as OpenHubCreateOptions['destinationType'],
          templateObjectName: args?.template_object_name as string,
          templateObjectType: ((args?.template_object_type as string | undefined) ?? 'ADSO') as OpenHubCreateOptions['templateObjectType'],
          writeMode: args?.write_mode as OpenHubCreateOptions['writeMode'],
          useTechnicalKey: args?.use_technical_key as boolean | undefined,
          connectionType: args?.connection_type as OpenHubCreateOptions['connectionType'],
          dbConnectionName: args?.db_connection_name as string | undefined,
          fileType: args?.file_type as OpenHubCreateOptions['fileType'],
          fileName: args?.file_name as string | undefined,
          separator: args?.separator as string | undefined,
          fileOnAppServer: args?.file_on_app_server as boolean | undefined,
          serverName: args?.server_name as string | undefined,
          logicalFileName: args?.logical_file_name as string | undefined,
          directory: args?.directory as string | undefined,
        };
        text = await bwCreateOpenHub(client, args?.open_hub_name as string, options);
        break;
      }

      case 'bw_update_open_hub': {
        const rawFields = args?.fields as Array<Record<string, unknown>> | undefined;
        const options: OpenHubUpdateOptions = {
          description: args?.description as string | undefined,
          writeMode: args?.write_mode as OpenHubUpdateOptions['writeMode'],
          useTechnicalKey: args?.use_technical_key as boolean | undefined,
          connectionType: args?.connection_type as OpenHubUpdateOptions['connectionType'],
          dbConnectionName: args?.db_connection_name as string | undefined,
          keyFields: args?.key_fields as string[] | undefined,
          externalFormatOn: args?.external_format_on as string[] | undefined,
          externalFormatOff: args?.external_format_off as string[] | undefined,
          fileType: args?.file_type as OpenHubUpdateOptions['fileType'],
          fileName: args?.file_name as string | undefined,
          separator: args?.separator as string | undefined,
          fileOnAppServer: args?.file_on_app_server as boolean | undefined,
          serverName: args?.server_name as string | undefined,
          logicalFileName: args?.logical_file_name as string | undefined,
          directory: args?.directory as string | undefined,
          sendNotificationRfc: args?.send_notification_rfc as boolean | undefined,
          rfcDestination: args?.rfc_destination as string | undefined,
          dtpExternalProgram: args?.dtp_external_program as boolean | undefined,
          fields: rawFields?.map((f) => ({
            name: f['name'] as string,
            infoObjectName: f['infoobject_name'] as string | undefined,
            type: f['type'] as string,
            length: f['length'] as number,
            label: f['label'] as string,
            isKey: f['is_key'] as boolean | undefined,
          })),
          removeFields: args?.remove_fields as string[] | undefined,
          renameFields: args?.rename_fields as Record<string, string> | undefined,
          transport: args?.transport as string | undefined,
        };
        text = await bwUpdateOpenHub(client, args?.open_hub_name as string, options);
        break;
      }

      case 'bw_create_aggregation_level':
        text = await bwCreateAggregationLevel(client, args?.aggregation_level_name as string, {
          label: args?.label as string,
          infoArea: args?.info_area as string,
          infoProvider: args?.info_provider as string,
          fields: args?.fields as string[] | undefined,
          package: args?.package as string | undefined,
          transport: args?.transport as string | undefined,
        });
        break;

      case 'bw_update_aggregation_level':
        text = await bwUpdateAggregationLevelFields(
          client,
          args?.aggregation_level_name as string,
          (args?.action as AggregationLevelFieldAction) ?? 'add_fields',
          args?.fields as string[],
          { transport: args?.transport as string | undefined }
        );
        break;

      case 'bw_get_aggregation_level':
        text = await bwGetAggregationLevel(client, args?.aggregation_level_name as string, (args?.format as 'text' | 'raw') ?? 'text');
        break;

      case 'bw_get_planning_function':
        text = await bwGetPlanningFunction(client, args?.planning_function_name as string, (args?.format as 'text' | 'raw') ?? 'text');
        break;

      case 'bw_update_planning_function':
        text = await bwUpdatePlanningFunction(
          client,
          args?.planning_function_name as string,
          {
            description: args?.description as string | undefined,
            charUsage: args?.char_usage as CharUsageChange[] | undefined,
            conditions: args?.conditions as ConditionChange[] | undefined,
            parameters: args?.parameters as ParameterChange[] | undefined,
            rule: args?.rule as number | undefined,
          },
          { transport: args?.transport as string | undefined }
        );
        break;

      case 'bw_create_planning_function':
        text = await bwCreatePlanningFunction(client, args?.planning_function_name as string, {
          label: args?.label as string,
          aggregationLevel: args?.aggregation_level as string,
          functionType: args?.function_type as string,
          infoArea: args?.info_area as string | undefined,
          package: args?.package as string | undefined,
          transport: args?.transport as string | undefined,
          charUsage: args?.char_usage as CharUsageChange[] | undefined,
          conditions: args?.conditions as ConditionChange[] | undefined,
          parameters: args?.parameters as ParameterChange[] | undefined,
          rule: args?.rule as number | undefined,
        });
        break;

      case 'bw_get_planning_sequence':
        text = await bwGetPlanningSequence(client, args?.planning_sequence_name as string, (args?.format as 'text' | 'raw') ?? 'text');
        break;

      case 'bw_get_conversion_type':
        text = await bwGetConversionType(
          client,
          args?.name as string,
          args?.kind as ConversionKind | undefined,
          (args?.format as 'text' | 'raw') ?? 'text',
        );
        break;

      case 'bw_create_conversion_type':
        text = await bwCreateConversionType(client, args as unknown as ConversionTypeInput, await resolveLogonUser(client));
        break;

      case 'bw_create_planning_sequence':
        text = await bwCreatePlanningSequence(client, args as unknown as CreatePlanningSequenceArgs);
        break;

      case 'bw_update_planning_sequence':
        text = await bwUpdatePlanningSequence(client, args as unknown as UpdatePlanningSequenceArgs);
        break;

      case 'bw_create_planning_filter':
        text = await bwCreatePlanningFilter(client, args as unknown as CreatePlanningFilterArgs);
        break;

      case 'bw_update_planning_filter':
        text = await bwUpdatePlanningFilter(client, args as unknown as UpdatePlanningFilterArgs);
        break;

      case 'bw_get_planning_filter':
        text = await bwGetPlanningFilter(client, args?.filter_name as string, (args?.format as 'text' | 'raw') ?? 'text');
        break;

      case 'bw_get_planning_properties':
        text = await bwGetPlanningProperties(client, args?.plan_provider_name as string, (args?.format as 'text' | 'raw') ?? 'text');
        break;

      case 'bw_list_process_chain_runs':
        text = await bwListProcessChainRuns(
          client,
          args?.chain_name as string | undefined,
          args?.date_from as string | undefined,
          args?.date_to as string | undefined,
          args?.status as string | undefined,
          (args?.limit as number | undefined) ?? 20,
        );
        break;

      case 'bw_get_process_chain_run_detail':
        text = await bwGetProcessChainRunDetail(
          client,
          args?.chain_id as string,
          args?.log_id as string,
          args?.include_warnings === true,
        );
        break;

      case 'bw_list_process_chain_last_status':
        text = await bwListProcessChainLastStatus(
          client,
          args?.status as string | undefined,
          args?.last_start_from as string | undefined,
          args?.last_start_to as string | undefined,
          args?.limit as number | undefined,
        );
        break;

      case 'bw_create_process_chain': {
        const rawSteps = (args?.steps as Array<Record<string, unknown>>) ?? [];
        const steps = rawSteps.map(mapChainStep);
        const rawEdges = (args?.edges as Array<Record<string, unknown>>) ?? [];
        const edges: EdgeDef[] = rawEdges.map((e) => ({
          from: e['from'] as string,
          to: e['to'] as string,
          status: e['status'] as 'neutral' | 'positive' | 'negative' | undefined,
          subStatus: e['sub_status'] as string | undefined,
        }));
        text = await bwCreateProcessChain(client, {
          name: args?.name as string,
          infoarea: args?.infoarea as string,
          description: args?.description as string,
          steps: steps as unknown as CreateProcessChainParams['steps'],
          edges,
          activate: (args?.activate as boolean) ?? false,
          triggerEvent: mapTriggerEvent(args?.trigger_event),
          package: args?.package as string | undefined,
          transportRequest: args?.transport_request as string | undefined,
        });
        break;
      }

      case 'bw_update_process_chain': {
        const rawSteps2 = (args?.steps as Array<Record<string, unknown>>) ?? [];
        const steps2 = rawSteps2.map(mapChainStep);
        const rawEdges2 = (args?.edges as Array<Record<string, unknown>>) ?? [];
        const edges2: EdgeDef[] = rawEdges2.map((e) => ({
          from: e['from'] as string,
          to: e['to'] as string,
          status: e['status'] as 'neutral' | 'positive' | 'negative' | undefined,
          subStatus: e['sub_status'] as string | undefined,
        }));
        text = await bwUpdateProcessChain(client, {
          name: args?.name as string,
          description: args?.description as string | undefined,
          infoarea: args?.infoarea as string | undefined,
          steps: steps2 as unknown as UpdateProcessChainParams['steps'],
          edges: edges2,
          activate: (args?.activate as boolean) ?? false,
          transportRequest: args?.transport_request as string | undefined,
          triggerEvent: mapTriggerEvent(args?.trigger_event),
        });
        break;
      }

      case 'bw_create_decision_variant':
        text = await bwCreateDecisionVariant(client, {
          name: args?.name as string,
          description: args?.description as string,
          formula: args?.formula as string,
          package: args?.package as string | undefined,
          transportRequest: args?.transport_request as string | undefined,
          thenLabel: args?.then_label as string | undefined,
          elseLabel: args?.else_label as string | undefined,
          thenEventNo: args?.then_event_no as string | undefined,
          elseEventNo: args?.else_event_no as string | undefined,
        });
        break;

      case 'bw_activate_process_chain':
        text = await bwActivateProcessChain(client, args?.name as string);
        break;

      case 'bw_start_process_chain':
        text = await bwStartProcessChain(client, args?.name as string, (args?.wait_seconds as number | undefined) ?? 0);
        break;

      case 'bw_restart_process_chain_step':
        text = await bwRestartProcessChainStep(
          client,
          args?.chain_id as string,
          args?.log_id as string,
          args?.process_id as string | undefined,
        );
        break;

      case 'bw_add_process_chain_error_links':
        text = await bwAddProcessChainErrorLinks(client, {
          name: args?.name as string,
          dtps: args?.dtps as string[] | undefined,
          activate: (args?.activate as boolean) ?? false,
          transportRequest: args?.transport_request as string | undefined,
        });
        break;

      case 'bw_swap_process_chain_dtp':
        text = await bwSwapProcessChainDtp(client, {
          name: args?.name as string,
          oldDtp: args?.old_dtp as string,
          newDtp: args?.new_dtp as string,
          refreshDescription: (args?.refresh_description as boolean | undefined) ?? true,
          activate: (args?.activate as boolean) ?? false,
          transportRequest: args?.transport_request as string | undefined,
        });
        break;

      case 'bw_append_process_chain_dtp':
        text = await bwAppendProcessChainDtp(client, {
          name: args?.name as string,
          dtp: args?.dtp as string,
          adsoact: args?.adsoact as string | undefined,
          before: args?.before as string | undefined,
          after: args?.after as string | undefined,
          predecessor: args?.predecessor as string | undefined,
          edgeMode: args?.edge_mode as 'both' | 'success_only' | undefined,
          activate: (args?.activate as boolean) ?? false,
          transportRequest: args?.transport_request as string | undefined,
        });
        break;

      case 'bw_add_process_chain_program':
        text = await bwAddProcessChainProgram(client, {
          name: args?.name as string,
          program: args?.program as string,
          variant: args?.variant as string | undefined,
          description: args?.description as string | undefined,
          before: args?.before as string | undefined,
          after: args?.after as string | undefined,
          predecessor: args?.predecessor as string | undefined,
          edgeMode: args?.edge_mode as 'both' | 'success_only' | undefined,
          programPackage: args?.program_package as string | undefined,
          programDescription: args?.program_description as string | undefined,
          variantDescription: args?.variant_description as string | undefined,
          synchronous: args?.synchronous as boolean | undefined,
          local: args?.local as boolean | undefined,
          activate: (args?.activate as boolean) ?? false,
          transportRequest: args?.transport_request as string | undefined,
        });
        break;

      case 'bw_add_process_chain_decision':
        text = await bwAddProcessChainDecision(client, {
          name: args?.name as string,
          variant: args?.variant as string,
          description: args?.description as string | undefined,
          before: args?.before as string | undefined,
          after: args?.after as string | undefined,
          continueOn: args?.continue_on as 'then' | 'else' | undefined,
          otherBranchTo: args?.other_branch_to as string,
          edgeMode: args?.edge_mode as 'both' | 'success_only' | undefined,
          activate: (args?.activate as boolean) ?? false,
          transportRequest: args?.transport_request as string | undefined,
        });
        break;

      case 'bw_add_process_chain_plswitch':
        text = await bwAddProcessChainPlanningSwitch(client, {
          name: args?.name as string,
          mode: args?.mode as 'load' | 'plan' | 'bracket',
          datastores: (args?.datastores as string[]) ?? [],
          description: args?.description as string | undefined,
          before: args?.before as string | undefined,
          after: args?.after as string | undefined,
          predecessor: args?.predecessor as string | undefined,
          around: args?.around as string | undefined,
          edgeMode: args?.edge_mode as 'both' | 'success_only' | undefined,
          activate: (args?.activate as boolean) ?? false,
          transportRequest: args?.transport_request as string | undefined,
        });
        break;

      case 'bw_add_process_chain_edge':
        text = await bwAddProcessChainEdge(client, {
          name: args?.name as string,
          from: args?.from as string,
          to: args?.to as string,
          status: args?.status as EdgeStatus | undefined,
          subStatus: args?.sub_status as string | undefined,
          activate: (args?.activate as boolean) ?? false,
          transportRequest: args?.transport_request as string | undefined,
        });
        break;

      case 'bw_remove_process_chain_edge':
        text = await bwRemoveProcessChainEdge(client, {
          name: args?.name as string,
          from: args?.from as string,
          to: args?.to as string,
          status: args?.status as EdgeStatus | undefined,
          subStatus: args?.sub_status as string | undefined,
          activate: (args?.activate as boolean) ?? false,
          transportRequest: args?.transport_request as string | undefined,
        });
        break;

      case 'bw_remove_process_chain_step':
        text = await bwRemoveProcessChainStep(client, {
          name: args?.name as string,
          step: args?.step as string,
          reconnect: (args?.reconnect as boolean | undefined) ?? true,
          activate: (args?.activate as boolean) ?? false,
          transportRequest: args?.transport_request as string | undefined,
        });
        break;

      case 'bw_create_transport_task':
        text = await bwCreateTransportTask(client, {
          transportRequest: args?.transport_request as string,
          user: args?.user as string,
        });
        break;

      case 'bw_move_transport_objects':
        text = await bwMoveTransportObjects(client, {
          source: args?.source as string,
          target: args?.target as string,
          objects: args?.objects as TransportObjectRef[] | undefined,
          allObjects: args?.all_objects as boolean | undefined,
        });
        break;

      case 'bw_reassign_transport_task':
        text = await bwReassignTransportTask(client, {
          task: args?.task as string,
          targetRequest: args?.target_request as string,
        });
        break;

      case 'bw_list_bpf_templates':
        text = await bwListBpfTemplates(client, args as unknown as Parameters<typeof bwListBpfTemplates>[1]);
        break;
      case 'bw_list_bpf_template_versions':
        text = await bwListBpfTemplateVersions(client, args as unknown as Parameters<typeof bwListBpfTemplateVersions>[1]);
        break;
      case 'bw_get_bpf_template':
        text = await bwGetBpfTemplate(client, args as unknown as Parameters<typeof bwGetBpfTemplate>[1]);
        break;
      case 'bw_get_bpf_report_variables':
        text = await bwGetBpfReportVariables(client, args as unknown as Parameters<typeof bwGetBpfReportVariables>[1]);
        break;
      case 'bw_list_bpf_web_applications':
        text = await bwListBpfWebApplications(client, (args ?? {}) as unknown as Parameters<typeof bwListBpfWebApplications>[1]);
        break;
      case 'bw_create_bpf_template':
        text = await bwCreateBpfTemplate(client, args as unknown as Parameters<typeof bwCreateBpfTemplate>[1]);
        break;
      case 'bw_copy_bpf_template':
        text = await bwCopyBpfTemplate(client, args as unknown as Parameters<typeof bwCopyBpfTemplate>[1]);
        break;
      case 'bw_new_bpf_template_version':
        text = await bwNewBpfTemplateVersion(client, args as unknown as BpfTemplateTarget);
        break;
      case 'bw_edit_bpf_template':
        text = await bwEditBpfTemplate(client, args as unknown as BpfTemplateTarget);
        break;
      case 'bw_update_bpf_template':
        text = await bwUpdateBpfTemplate(client, args as unknown as Parameters<typeof bwUpdateBpfTemplate>[1]);
        break;
      case 'bw_validate_bpf_template':
        text = await bwValidateBpfTemplate(client, args as unknown as BpfTemplateTarget);
        break;
      case 'bw_activate_bpf_template':
        text = await bwActivateBpfTemplate(client, args as unknown as BpfTemplateTarget);
        break;
      case 'bw_unlock_bpf_template':
        text = await bwUnlockBpfTemplate(client, args as unknown as BpfTemplateTarget);
        break;
      case 'bw_delete_bpf_template_draft':
        text = await bwDeleteBpfTemplateDraft(client, args as unknown as BpfTemplateTarget);
        break;
      case 'bw_add_bpf_template_to_transport':
        text = await bwAddBpfTemplateToTransport(client, args as unknown as Parameters<typeof bwAddBpfTemplateToTransport>[1]);
        break;
      case 'bw_add_bpf_activity':
        text = await bwAddBpfActivity(client, args as unknown as Parameters<typeof bwAddBpfActivity>[1]);
        break;
      case 'bw_update_bpf_activity':
        text = await bwUpdateBpfActivity(client, args as unknown as Parameters<typeof bwUpdateBpfActivity>[1]);
        break;
      case 'bw_remove_bpf_activity':
        text = await bwRemoveBpfActivity(client, args as unknown as Parameters<typeof bwRemoveBpfActivity>[1]);
        break;
      case 'bw_move_bpf_activity':
        text = await bwMoveBpfActivity(client, args as unknown as Parameters<typeof bwMoveBpfActivity>[1]);
        break;
      case 'bw_add_bpf_action':
        text = await bwAddBpfAction(client, args as unknown as Parameters<typeof bwAddBpfAction>[1]);
        break;
      case 'bw_update_bpf_action':
        text = await bwUpdateBpfAction(client, args as unknown as Parameters<typeof bwUpdateBpfAction>[1]);
        break;
      case 'bw_remove_bpf_action':
        text = await bwRemoveBpfAction(client, args as unknown as Parameters<typeof bwRemoveBpfAction>[1]);
        break;
      case 'bw_move_bpf_action':
        text = await bwMoveBpfAction(client, args as unknown as Parameters<typeof bwMoveBpfAction>[1]);
        break;
      case 'bw_get_bpf_monitor':
        text = await bwGetBpfMonitor(client, args as unknown as Parameters<typeof bwGetBpfMonitor>[1]);
        break;
      case 'bw_list_bpf_instances':
        text = await bwListBpfInstances(client, args as unknown as Parameters<typeof bwListBpfInstances>[1]);
        break;
      case 'bw_get_bpf_instance':
        text = await bwGetBpfInstance(client, args as unknown as Parameters<typeof bwGetBpfInstance>[1]);
        break;
      case 'bw_list_bpf_todo':
        text = await bwListBpfTodo(client, args as unknown as Parameters<typeof bwListBpfTodo>[1]);
        break;
      case 'bw_list_bpf_reopen_activities':
        text = await bwListBpfReopenActivities(client, args as unknown as Parameters<typeof bwListBpfReopenActivities>[1]);
        break;
      case 'bw_create_bpf_instance':
        text = await bwCreateBpfInstance(client, args as unknown as Parameters<typeof bwCreateBpfInstance>[1]);
        break;
      case 'bw_start_bpf_instance':
      case 'bw_suspend_bpf_instance':
      case 'bw_resume_bpf_instance':
      case 'bw_reset_bpf_instance':
      case 'bw_finalize_bpf_instance':
      case 'bw_archive_bpf_instance': {
        const verb = name.slice('bw_'.length, -'_bpf_instance'.length);
        text = await bwBpfInstanceAction(
          client,
          (verb === 'archive' ? 'ARCHIVE' : verb) as Parameters<typeof bwBpfInstanceAction>[1],
          args as unknown as Parameters<typeof bwBpfInstanceAction>[2],
        );
        break;
      }
      case 'bw_delete_bpf_instance':
        text = await bwDeleteBpfInstance(client, args as unknown as Parameters<typeof bwDeleteBpfInstance>[1]);
        break;
      case 'bw_change_bpf_instance_owner':
        text = await bwChangeBpfInstanceOwner(client, args as unknown as Parameters<typeof bwChangeBpfInstanceOwner>[1]);
        break;
      case 'bw_set_bpf_activity_performers':
        text = await bwSetBpfActivityPerformers(client, args as unknown as Parameters<typeof bwSetBpfActivityPerformers>[1]);
        break;
      case 'bw_complete_bpf_activity':
      case 'bw_reopen_bpf_activity':
      case 'bw_approve_bpf_activity':
      case 'bw_reject_bpf_activity':
        text = await bwBpfActivityAction(
          client,
          name.slice('bw_'.length, -'_bpf_activity'.length) as Parameters<typeof bwBpfActivityAction>[1],
          args as unknown as Parameters<typeof bwBpfActivityAction>[2],
        );
        break;

      default:
        throw new Error(`Tool '${name}' is defined but has no handler.`);
    }

    return { content: [{ type: 'text', text }] };
  } catch (error: unknown) {
    const full = error instanceof Error ? error.message : String(error);
    // Over HTTP the caller is remote: the full text goes to the log, the answer leaves out
    // where the backend lives. Under stdio the operator is the caller and sees everything.
    const remote = currentClient();
    const message = remote ? redactBackend(trimBackendDocuments(full), remote.baseUrl) : full;
    if (remote && message !== full) process.stderr.write(`[error] ${name}: ${full}\n`);
    // Return as error content so Claude can see the details
    return {
      content: [{ type: 'text', text: `Error: ${message}` }],
      isError: true,
    };
  }
}

// ── Server ────────────────────────────────────────────────────────────────────

// The package version doubles as the advertised server version; a hardcoded copy here
// drifted to 0.1.0 while the package was at 1.4.0.
const { version: VERSION } = createRequire(import.meta.url)('../package.json') as { version: string };

/**
 * Sent in the MCP initialize response. Clients that defer tool loading use it to decide
 * whether this server's tools are worth fetching at all, so the domain is named up front.
 * BW_MCP_SYSTEM_LABEL exists because several instances of this server typically point at
 * different BW systems (dev/QA/prod), and some clients show an opaque connector id instead
 * of the advertised server name — the label is then the only thing that tells the model
 * which system it is talking to, without a probing tool call.
 *
 * On a classic BW release a paragraph naming the route that does work is appended. It uses
 * the cached platform verdict and never detects on its own: this runs while the server is
 * being built, before any client exists. stdio detects at startup and the HTTP transport
 * per request before it builds the server, so the verdict is there by the time it matters.
 */
function buildInstructions(): string {
  const label = process.env.BW_MCP_SYSTEM_LABEL;
  return [
    ...(label ? [`Connected SAP BW system: ${label}.`, ''] : []),
    'SAP BW modeling over the BW backend APIs: aDSOs, InfoObjects, CompositeProviders,',
    'transformations, DTPs, DataSources, InfoSources, source systems, process chains and',
    'their runs, requests/loads, queries and query data, planning artifacts, and transports.',
    'Reach for it for any question about BW metadata, data flows, load monitoring, or query',
    'definitions on this system.',
    '',
    'One BW system per instance: there is no system selector, by design.',
    ...(toolMode() === 'focused'
      ? [
          '',
          'Focused tool surface: each tool stands for a group of operations selected by its type',
          'or operation parameter. bw_describe lists them and gives the complete parameter',
          'definition of one operation.',
        ]
      : []),
    // The platform's routes name full tools; in focused mode the model only sees the focused ones.
    ...platformInstructions(cachedPlatform()).map((line) => (toolMode() === 'focused' ? translateToolNames(line) : line)),
  ].join('\n');
}

/**
 * Build an MCP server with every tool registered.
 *
 * A factory rather than a module-level instance: the SDK binds a Server to exactly one
 * transport for its lifetime, so the stateless HTTP transport needs a fresh one per
 * request. stdio calls this once.
 */
export function createServer(): Server {
  const server = new Server(
    // BW_MCP_SERVER_NAME lets each instance advertise which system it fronts (e.g.
    // "bw-mcp-prod"), so clients that key on the handshake name can tell them apart.
    { name: process.env.BW_MCP_SERVER_NAME || 'bw-modeling-mcp', version: VERSION },
    { capabilities: { tools: {} }, instructions: buildInstructions() }
  );

  server.setRequestHandler(ListToolsRequestSchema, async (_request, extra) => {
    // Two independent filters: what the caller may not invoke (scope), and what this system
    // cannot answer (platform). A model never proposes a call that is denied or must fail.
    // Listing must never fail on account of detection — an unconfigured or unreachable
    // system yields the cached verdict if there is one, and otherwise no platform filter.
    let profile;
    try {
      profile = await withSessionScope(() => ensurePlatform(currentClient() ?? createClientFromEnv()));
    } catch {
      profile = cachedPlatform();
    }
    const offered = filterToolsByPlatform(filterToolsByScope(TOOL_DEFINITIONS, extra.authInfo), profile);
    // The focused surface is built from the offered full tools, so whatever the scope or the
    // platform removes is gone from the focused tools' discriminators too.
    const listed = toolMode() === 'focused' ? buildFocusedTools(offered as ToolDefinition[]) : (offered as ToolDefinition[]);
    return { tools: presentTools(listed, offered.map((t) => t.name)) };
  });

  server.setRequestHandler(CallToolRequestSchema, (request, extra) =>
    withSessionScope(async () => {
      if (toolMode() === 'focused') {
        const offered = filterToolsByPlatform(
          filterToolsByScope(TOOL_DEFINITIONS, extra.authInfo),
          cachedPlatform(),
        ) as ToolDefinition[];
        const resolved = resolveFocusedCall(request.params.name, request.params.arguments, offered);
        if (resolved?.kind === 'describe') return { content: [{ type: 'text' as const, text: resolved.text }] };
        if (resolved?.kind === 'error') return { content: [{ type: 'text' as const, text: resolved.text }], isError: true };
        if (resolved?.kind === 'dispatch') {
          // The full tool's own scope and platform checks apply to the forwarded call.
          return handleToolCall({ params: { name: resolved.tool, arguments: resolved.arguments } }, extra);
        }
      }
      // A full tool name is answered in either mode: a client holding a list from the other mode keeps working.
      return handleToolCall(request, extra);
    }));

  return server;
}

/**
 * Populate MEDIA_TYPES on first use rather than at startup.
 *
 * The HTTP transport has no credentials at boot — they arrive with the request — so
 * discovery cannot run there. The type->MIME map is system metadata, identical for every
 * caller, so one process-wide cache is correct.
 *
 * Cleared on failure: otherwise one transient error during the very first request would
 * leave the fallbacks in place for the life of the process, and later reads would fail
 * with a misleading "object type not supported on this system".
 */
let discovery: Promise<void> | null = null;
export function ensureMediaTypes(client: BwClient): Promise<void> {
  if (!discovery) {
    discovery = client.loadMediaTypes().catch((err) => {
      discovery = null;
      process.stderr.write(`[bw-modeling-mcp] Warning: discovery failed, using hardcoded media type fallbacks (${err})\n`);
    });
  }
  return discovery;
}

// ── Start (stdio) ─────────────────────────────────────────────────────────────

export async function startStdio(): Promise<void> {
  // Detect the platform before the server is built, so the instructions sent with the
  // very first handshake already name the right route. One process, one BW system, and
  // credentials are present at startup here — unlike the HTTP transport, where they
  // arrive with the request.
  try {
    const profile = await withSessionScope(() => ensurePlatform(createClientFromEnv()));
    process.stderr.write(`[bw-modeling-mcp] Platform: ${profile.detail}\n`);
  } catch (err) {
    process.stderr.write(`[bw-modeling-mcp] Warning: platform detection skipped (${err})\n`);
  }

  // The client is gone once stdin ends. Sessions still open then — a lock nobody will release,
  // a call still running — are ended rather than left to the ICF timeout, bounded so a dead
  // backend cannot keep the process alive.
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    const limit = new Promise((resolve) => setTimeout(resolve, 5000).unref());
    void Promise.race([closeAllSessions(), limit]).finally(() => process.exit(0));
  };
  process.stdin.on('end', stop);
  process.stdin.on('close', stop);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const) process.on(signal, stop);

  const transport = new StdioServerTransport();
  await createServer().connect(transport);
  // Log to stderr only (stdout is used for MCP protocol messages)
  process.stderr.write('bw-modeling-mcp server started\n');
}

// ── Backward-compatible entrypoint ──────────────────────────────────────────────
//
// Historically the stdio server was launched via `node dist/index.js`, and many local
// MCP client configs still point there. The BTP refactor turned this file into a shared
// module imported by stdio.ts and http.ts, so it no longer self-started. Restore the old
// behaviour: start the stdio server when this file is the process entry point. When it is
// imported (stdio.ts / http.ts), import.meta.url differs from argv[1], so this is a no-op
// and never double-starts.
function isRunAsMain(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (isRunAsMain()) {
  startStdio().catch((err) => {
    process.stderr.write(`Fatal error: ${err}\n`);
    process.exit(1);
  });
}
