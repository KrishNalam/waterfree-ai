
export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  
  "graphql_public": {
          Tables: {
            [_ in never]: never
          }
          Views: {
            [_ in never]: never
          }
          Functions: {
            "graphql":
{ Args: { "extensions"?: Json,"operationName"?: string,"query"?: string,"variables"?: Json }; Returns: Json
                           }
          }
          Enums: {
            [_ in never]: never
          }
          CompositeTypes: {
            [_ in never]: never
          }
        },"public": {
          Tables: {
            "alerts": {
                  Row: {
                    "created_at": string,"id": number,"kind": string,"message": string,"opened_sim_time": string,"resolved_sim_time": string | null,"run_id": string,"severity": string,"site_id": string,"source": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: never,"kind": string,"message": string,"opened_sim_time": string,"resolved_sim_time"?: string | null,"run_id": string,"severity": string,"site_id": string,"source": string
                  }
                  Update: {
                    "created_at"?: string,"id"?: never,"kind"?: string,"message"?: string,"opened_sim_time"?: string,"resolved_sim_time"?: string | null,"run_id"?: string,"severity"?: string,"site_id"?: string,"source"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "alerts_run_id_fkey"
      columns: ["run_id"]
isOneToOne: false
      referencedRelation: "runs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "alerts_site_id_fkey"
      columns: ["site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["id"]
    }
                  ]
                },"commands": {
                  Row: {
                    "boiler_setpoint_c": number | null,"controller": string,"created_at": string,"defer_training": boolean,"dry_max_kw": number,"effective_sim_time": string,"gh_max_kw": number,"id": number,"reason": string,"reason_codes": (string)[],"run_id": string,"safe_mode": boolean,"site_id": string,"tank_charge_kw": number,"tank_discharge_kw": number,"vent_frac": number
                  }
                  ComputedFields: never
                  Insert: {
                    "boiler_setpoint_c"?: number | null,"controller": string,"created_at"?: string,"defer_training": boolean,"dry_max_kw": number,"effective_sim_time": string,"gh_max_kw": number,"id"?: never,"reason": string,"reason_codes": (string)[],"run_id": string,"safe_mode": boolean,"site_id": string,"tank_charge_kw"?: number,"tank_discharge_kw"?: number,"vent_frac": number
                  }
                  Update: {
                    "boiler_setpoint_c"?: number | null,"controller"?: string,"created_at"?: string,"defer_training"?: boolean,"dry_max_kw"?: number,"effective_sim_time"?: string,"gh_max_kw"?: number,"id"?: never,"reason"?: string,"reason_codes"?: (string)[],"run_id"?: string,"safe_mode"?: boolean,"site_id"?: string,"tank_charge_kw"?: number,"tank_discharge_kw"?: number,"vent_frac"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "commands_run_id_fkey"
      columns: ["run_id"]
isOneToOne: false
      referencedRelation: "runs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "commands_site_id_fkey"
      columns: ["site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["id"]
    }
                  ]
                },"decisions": {
                  Row: {
                    "command_changed": boolean,"command_id": number | null,"controller": string,"created_at": string,"id": number,"inputs": NonNullable<Json>,"override_applied": boolean,"plan": Json | null,"reason": string,"reason_codes": (string)[],"run_id": string,"sim_time": string,"site_id": string,"stale": boolean
                  }
                  ComputedFields: never
                  Insert: {
                    "command_changed": boolean,"command_id"?: number | null,"controller": string,"created_at"?: string,"id"?: never,"inputs": NonNullable<Json>,"override_applied"?: boolean,"plan"?: Json | null,"reason": string,"reason_codes"?: (string)[],"run_id": string,"sim_time": string,"site_id": string,"stale": boolean
                  }
                  Update: {
                    "command_changed"?: boolean,"command_id"?: number | null,"controller"?: string,"created_at"?: string,"id"?: never,"inputs"?: NonNullable<Json>,"override_applied"?: boolean,"plan"?: Json | null,"reason"?: string,"reason_codes"?: (string)[],"run_id"?: string,"sim_time"?: string,"site_id"?: string,"stale"?: boolean
                  }
                  Relationships: [
                    {
      foreignKeyName: "decisions_command_id_fkey"
      columns: ["command_id"]
isOneToOne: false
      referencedRelation: "commands"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "decisions_run_id_fkey"
      columns: ["run_id"]
isOneToOne: false
      referencedRelation: "runs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "decisions_site_id_fkey"
      columns: ["site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["id"]
    }
                  ]
                },"faults": {
                  Row: {
                    "cleared_at": string | null,"created_at": string,"created_by": string | null,"id": number,"kind": string,"run_id": string,"site_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "cleared_at"?: string | null,"created_at"?: string,"created_by"?: string | null,"id"?: never,"kind": string,"run_id": string,"site_id": string
                  }
                  Update: {
                    "cleared_at"?: string | null,"created_at"?: string,"created_by"?: string | null,"id"?: never,"kind"?: string,"run_id"?: string,"site_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "faults_run_id_fkey"
      columns: ["run_id"]
isOneToOne: false
      referencedRelation: "runs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "faults_site_id_fkey"
      columns: ["site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["id"]
    }
                  ]
                },"operator_overrides": {
                  Row: {
                    "applied_decision_id": number | null,"applied_sim_time": string | null,"created_at": string,"created_by": string | null,"id": number,"param": string,"run_id": string,"site_id": string,"value": number
                  }
                  ComputedFields: never
                  Insert: {
                    "applied_decision_id"?: number | null,"applied_sim_time"?: string | null,"created_at"?: string,"created_by"?: string | null,"id"?: never,"param": string,"run_id": string,"site_id": string,"value": number
                  }
                  Update: {
                    "applied_decision_id"?: number | null,"applied_sim_time"?: string | null,"created_at"?: string,"created_by"?: string | null,"id"?: never,"param"?: string,"run_id"?: string,"site_id"?: string,"value"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "operator_overrides_applied_decision_id_fkey"
      columns: ["applied_decision_id"]
isOneToOne: false
      referencedRelation: "decisions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "operator_overrides_run_id_fkey"
      columns: ["run_id"]
isOneToOne: false
      referencedRelation: "runs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "operator_overrides_site_id_fkey"
      columns: ["site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["id"]
    }
                  ]
                },"readings": {
                  Row: {
                    "applied_command_id": number | null,"backup_heat_kwh_cum": number,"boiler_setpoint_c": number | null,"comfort_min_cum": number,"dry_fan_kwh_cum": number,"dry_kwh_cum": number,"faults_active": (string)[],"gas_kwh_cum": number,"gh_kwh_cum": number,"gh_pump_kwh_cum": number,"gh_pump_ok": boolean,"gh_temp_c": number | null,"inference_kw": number,"it_kw": number,"it_kwh_cum": number,"jobs_deferred_min_cum": number,"jobs_missed_cum": number,"jobs_running": number,"jobs_waiting": number,"minutes_cum": number,"q_backup_kw": number,"q_dry_kw": number,"q_gh_kw": number,"q_sun_kw": number,"q_tank_in_kw": number,"q_tank_out_kw": number,"q_tower_kw": number,"q_vent_kw": number,"received_at": string,"run_id": string,"sim_time": string,"site_id": string,"sw_wm2": number,"t_out_c": number,"tank_in_kwh_cum": number,"tank_out_kwh_cum": number,"tank_soc_kwh": number,"tower_fan_kwh_cum": number,"tower_kwh_cum": number,"training_backlog_kwh": number,"training_kw": number,"training_min_slack_min": number,"vent_frac": number,"water_l_cum": number
                  }
                  ComputedFields: never
                  Insert: {
                    "applied_command_id"?: number | null,"backup_heat_kwh_cum": number,"boiler_setpoint_c"?: number | null,"comfort_min_cum": number,"dry_fan_kwh_cum": number,"dry_kwh_cum": number,"faults_active"?: (string)[],"gas_kwh_cum": number,"gh_kwh_cum": number,"gh_pump_kwh_cum": number,"gh_pump_ok": boolean,"gh_temp_c"?: number | null,"inference_kw": number,"it_kw": number,"it_kwh_cum": number,"jobs_deferred_min_cum"?: number,"jobs_missed_cum"?: number,"jobs_running": number,"jobs_waiting": number,"minutes_cum": number,"q_backup_kw": number,"q_dry_kw": number,"q_gh_kw": number,"q_sun_kw": number,"q_tank_in_kw"?: number,"q_tank_out_kw"?: number,"q_tower_kw": number,"q_vent_kw": number,"received_at"?: string,"run_id": string,"sim_time": string,"site_id": string,"sw_wm2": number,"t_out_c": number,"tank_in_kwh_cum"?: number,"tank_out_kwh_cum"?: number,"tank_soc_kwh"?: number,"tower_fan_kwh_cum": number,"tower_kwh_cum": number,"training_backlog_kwh"?: number,"training_kw": number,"training_min_slack_min"?: number,"vent_frac": number,"water_l_cum": number
                  }
                  Update: {
                    "applied_command_id"?: number | null,"backup_heat_kwh_cum"?: number,"boiler_setpoint_c"?: number | null,"comfort_min_cum"?: number,"dry_fan_kwh_cum"?: number,"dry_kwh_cum"?: number,"faults_active"?: (string)[],"gas_kwh_cum"?: number,"gh_kwh_cum"?: number,"gh_pump_kwh_cum"?: number,"gh_pump_ok"?: boolean,"gh_temp_c"?: number | null,"inference_kw"?: number,"it_kw"?: number,"it_kwh_cum"?: number,"jobs_deferred_min_cum"?: number,"jobs_missed_cum"?: number,"jobs_running"?: number,"jobs_waiting"?: number,"minutes_cum"?: number,"q_backup_kw"?: number,"q_dry_kw"?: number,"q_gh_kw"?: number,"q_sun_kw"?: number,"q_tank_in_kw"?: number,"q_tank_out_kw"?: number,"q_tower_kw"?: number,"q_vent_kw"?: number,"received_at"?: string,"run_id"?: string,"sim_time"?: string,"site_id"?: string,"sw_wm2"?: number,"t_out_c"?: number,"tank_in_kwh_cum"?: number,"tank_out_kwh_cum"?: number,"tank_soc_kwh"?: number,"tower_fan_kwh_cum"?: number,"tower_kwh_cum"?: number,"training_backlog_kwh"?: number,"training_kw"?: number,"training_min_slack_min"?: number,"vent_frac"?: number,"water_l_cum"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "readings_run_id_fkey"
      columns: ["run_id"]
isOneToOne: false
      referencedRelation: "runs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "readings_site_id_fkey"
      columns: ["site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["id"]
    }
                  ]
                },"readings_hourly": {
                  Row: {
                    "gas_kwh": number | null,"gh_temp_c_avg": number | null,"gh_temp_c_max": number | null,"gh_temp_c_min": number | null,"hour": string,"it_kw_avg": number | null,"n": number,"q_backup_kw_avg": number | null,"q_dry_kw_avg": number | null,"q_gh_kw_avg": number | null,"q_tower_kw_avg": number | null,"run_id": string,"site_id": string,"sw_wm2_avg": number | null,"t_out_c_avg": number | null,"updated_at": string,"water_l": number | null
                  }
                  ComputedFields: never
                  Insert: {
                    "gas_kwh"?: number | null,"gh_temp_c_avg"?: number | null,"gh_temp_c_max"?: number | null,"gh_temp_c_min"?: number | null,"hour": string,"it_kw_avg"?: number | null,"n": number,"q_backup_kw_avg"?: number | null,"q_dry_kw_avg"?: number | null,"q_gh_kw_avg"?: number | null,"q_tower_kw_avg"?: number | null,"run_id": string,"site_id": string,"sw_wm2_avg"?: number | null,"t_out_c_avg"?: number | null,"updated_at"?: string,"water_l"?: number | null
                  }
                  Update: {
                    "gas_kwh"?: number | null,"gh_temp_c_avg"?: number | null,"gh_temp_c_max"?: number | null,"gh_temp_c_min"?: number | null,"hour"?: string,"it_kw_avg"?: number | null,"n"?: number,"q_backup_kw_avg"?: number | null,"q_dry_kw_avg"?: number | null,"q_gh_kw_avg"?: number | null,"q_tower_kw_avg"?: number | null,"run_id"?: string,"site_id"?: string,"sw_wm2_avg"?: number | null,"t_out_c_avg"?: number | null,"updated_at"?: string,"water_l"?: number | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "readings_hourly_run_id_fkey"
      columns: ["run_id"]
isOneToOne: false
      referencedRelation: "runs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "readings_hourly_site_id_fkey"
      columns: ["site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["id"]
    }
                  ]
                },"rollup_state": {
                  Row: {
                    "id": number,"last_received_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "id"?: number,"last_received_at"?: string
                  }
                  Update: {
                    "id"?: number,"last_received_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"run_baselines": {
                  Row: {
                    "aux_kwh_cum": (number)[],"created_at": string,"gas_kwh_cum": (number)[],"it_kwh_cum": (number)[],"run_id": string,"site_id": string,"step_min": number,"water_l_cum": (number)[]
                  }
                  ComputedFields: never
                  Insert: {
                    "aux_kwh_cum": (number)[],"created_at"?: string,"gas_kwh_cum": (number)[],"it_kwh_cum": (number)[],"run_id": string,"site_id": string,"step_min": number,"water_l_cum": (number)[]
                  }
                  Update: {
                    "aux_kwh_cum"?: (number)[],"created_at"?: string,"gas_kwh_cum"?: (number)[],"it_kwh_cum"?: (number)[],"run_id"?: string,"site_id"?: string,"step_min"?: number,"water_l_cum"?: (number)[]
                  }
                  Relationships: [
                    {
      foreignKeyName: "run_baselines_run_id_fkey"
      columns: ["run_id"]
isOneToOne: true
      referencedRelation: "runs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "run_baselines_site_id_fkey"
      columns: ["site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["id"]
    }
                  ]
                },"runs": {
                  Row: {
                    "compare_group": string | null,"constants": NonNullable<Json>,"controller": string,"created_at": string,"error": string | null,"finished_at": string | null,"horizon_min": number | null,"id": string,"mode": string,"requested_by": string | null,"scenario_key": string,"seed": number,"sim_start": string | null,"site_config": NonNullable<Json>,"site_id": string,"speed": number,"started_at": string | null,"status": string
                  }
                  ComputedFields: never
                  Insert: {
                    "compare_group"?: string | null,"constants"?: NonNullable<Json>,"controller": string,"created_at"?: string,"error"?: string | null,"finished_at"?: string | null,"horizon_min"?: number | null,"id"?: string,"mode"?: string,"requested_by"?: string | null,"scenario_key": string,"seed": number,"sim_start"?: string | null,"site_config"?: NonNullable<Json>,"site_id": string,"speed"?: number,"started_at"?: string | null,"status"?: string
                  }
                  Update: {
                    "compare_group"?: string | null,"constants"?: NonNullable<Json>,"controller"?: string,"created_at"?: string,"error"?: string | null,"finished_at"?: string | null,"horizon_min"?: number | null,"id"?: string,"mode"?: string,"requested_by"?: string | null,"scenario_key"?: string,"seed"?: number,"sim_start"?: string | null,"site_config"?: NonNullable<Json>,"site_id"?: string,"speed"?: number,"started_at"?: string | null,"status"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "runs_scenario_key_fkey"
      columns: ["scenario_key"]
isOneToOne: false
      referencedRelation: "scenarios"
      referencedColumns: ["key"]
    },{
      foreignKeyName: "runs_site_id_fkey"
      columns: ["site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["id"]
    }
                  ]
                },"scenarios": {
                  Row: {
                    "definition": NonNullable<Json>,"end_date": string,"key": string,"lat": number,"location_name": string,"lon": number,"name": string,"site_id": string | null,"start_date": string
                  }
                  ComputedFields: never
                  Insert: {
                    "definition": NonNullable<Json>,"end_date": string,"key": string,"lat": number,"location_name": string,"lon": number,"name": string,"site_id"?: string | null,"start_date": string
                  }
                  Update: {
                    "definition"?: NonNullable<Json>,"end_date"?: string,"key"?: string,"lat"?: number,"location_name"?: string,"lon"?: number,"name"?: string,"site_id"?: string | null,"start_date"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "scenarios_site_id_fkey"
      columns: ["site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["id"]
    }
                  ]
                },"site_device_keys": {
                  Row: {
                    "created_at": string,"id": number,"key_sha256": string,"label": string,"revoked_at": string | null,"site_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: never,"key_sha256": string,"label"?: string,"revoked_at"?: string | null,"site_id": string
                  }
                  Update: {
                    "created_at"?: string,"id"?: never,"key_sha256"?: string,"label"?: string,"revoked_at"?: string | null,"site_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "site_device_keys_site_id_fkey"
      columns: ["site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["id"]
    }
                  ]
                },"site_members": {
                  Row: {
                    "role": string,"site_id": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "role"?: string,"site_id": string,"user_id": string
                  }
                  Update: {
                    "role"?: string,"site_id"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "site_members_site_id_fkey"
      columns: ["site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["id"]
    }
                  ]
                },"sites": {
                  Row: {
                    "band_high_c": number,"band_low_c": number,"boiler_capacity_kw": number,"created_at": string,"dry_max_kw": number,"gh_floor_m2": number,"gh_loop_capacity_kw": number,"heating_setpoint_c": number,"id": string,"it_capacity_kw": number,"lat": number,"lon": number,"name": string,"slug": string,"tank_capacity_kwh": number,"tank_max_kw": number,"vent_setpoint_c": number
                  }
                  ComputedFields: never
                  Insert: {
                    "band_high_c"?: number,"band_low_c"?: number,"boiler_capacity_kw"?: number,"created_at"?: string,"dry_max_kw"?: number,"gh_floor_m2"?: number,"gh_loop_capacity_kw"?: number,"heating_setpoint_c"?: number,"id"?: string,"it_capacity_kw"?: number,"lat": number,"lon": number,"name": string,"slug": string,"tank_capacity_kwh"?: number,"tank_max_kw"?: number,"vent_setpoint_c"?: number
                  }
                  Update: {
                    "band_high_c"?: number,"band_low_c"?: number,"boiler_capacity_kw"?: number,"created_at"?: string,"dry_max_kw"?: number,"gh_floor_m2"?: number,"gh_loop_capacity_kw"?: number,"heating_setpoint_c"?: number,"id"?: string,"it_capacity_kw"?: number,"lat"?: number,"lon"?: number,"name"?: string,"slug"?: string,"tank_capacity_kwh"?: number,"tank_max_kw"?: number,"vent_setpoint_c"?: number
                  }
                  Relationships: [
                    
                  ]
                },"weather_forecasts": {
                  Row: {
                    "issued_at": string,"lead_h": number,"run_id": string,"site_id": string,"sw_wm2": number,"temp_c": number,"valid_time": string
                  }
                  ComputedFields: never
                  Insert: {
                    "issued_at": string,"lead_h": number,"run_id": string,"site_id": string,"sw_wm2": number,"temp_c": number,"valid_time": string
                  }
                  Update: {
                    "issued_at"?: string,"lead_h"?: number,"run_id"?: string,"site_id"?: string,"sw_wm2"?: number,"temp_c"?: number,"valid_time"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "weather_forecasts_run_id_fkey"
      columns: ["run_id"]
isOneToOne: false
      referencedRelation: "runs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "weather_forecasts_site_id_fkey"
      columns: ["site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["id"]
    }
                  ]
                },"weather_hourly": {
                  Row: {
                    "scenario_key": string,"sw_wm2": number,"temp_c": number,"time": string
                  }
                  ComputedFields: never
                  Insert: {
                    "scenario_key": string,"sw_wm2": number,"temp_c": number,"time": string
                  }
                  Update: {
                    "scenario_key"?: string,"sw_wm2"?: number,"temp_c"?: number,"time"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "weather_hourly_scenario_key_fkey"
      columns: ["scenario_key"]
isOneToOne: false
      referencedRelation: "scenarios"
      referencedColumns: ["key"]
    }
                  ]
                }
          }
          Views: {
            [_ in never]: never
          }
          Functions: {
            "clear_fault":
{ Args: { "p_kind": string,"p_run": string }; Returns: undefined
                           },
"create_scenario":
{ Args: { "p_end": string,"p_lat": number,"p_location_name": string,"p_lon": number,"p_name": string,"p_site": string,"p_start": string }; Returns: string
                           },
"device_ingest":
{ Args: { "p_key": string,"p_readings": Json,"p_run_id": string }; Returns: Json
                           },
"device_key_valid":
{ Args: { "p_key": string }; Returns: boolean
                           },
"forecast_at":
{ Args: { "p_at": string,"p_run": string }; Returns: {
              "issued_at": string,
"lead_h": number,
"run_id": string,
"site_id": string,
"sw_wm2": number,
"temp_c": number,
"valid_time": string
            }[]
                          SetofOptions: {
        from: "*"
        to: "weather_forecasts"
        isOneToOne: false
        isSetofReturn: true
      } },
"inject_fault":
{ Args: { "p_kind": string,"p_run": string }; Returns: number
                           },
"is_site_member":
{ Args: { "p_site": string }; Returns: boolean
                           },
"is_site_operator":
{ Args: { "p_site": string }; Returns: boolean
                           },
"readings_series":
{ Args: { "p_bucket_min": number,"p_from": string,"p_run": string,"p_to": string }; Returns: {
              "bucket": string,"gas_kwh_cum": number,"gh_temp_c": number,"gh_temp_max_c": number,"gh_temp_min_c": number,"inference_kw": number,"it_kw": number,"it_kwh_cum": number,"n": number,"q_backup_kw": number,"q_dry_kw": number,"q_gh_kw": number,"q_sun_kw": number,"q_tank_in_kw": number,"q_tank_out_kw": number,"q_tower_kw": number,"q_vent_kw": number,"sw_wm2": number,"t_out_c": number,"tank_soc_kwh": number,"training_kw": number,"vent_frac": number,"water_l_cum": number
            }[]
                           },
"request_run":
{ Args: { "p_controllers": (string)[],"p_scenario_key": string,"p_seed": number,"p_site": string,"p_speed"?: number }; Returns: string[]
                           },
"rollup_readings":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"run_summary":
{ Args: { "p_run": string,"p_until_minute"?: number }; Returns: Json
                           },
"set_override":
{ Args: { "p_param": string,"p_run": string,"p_value": number }; Returns: number
                           },
"stop_run":
{ Args: { "p_run": string }; Returns: undefined
                           }
          }
          Enums: {
            [_ in never]: never
          }
          CompositeTypes: {
            [_ in never]: never
          }
        }
}

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
  ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
      Row: infer R
    }
    ? R
    : never
  : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Insert: infer I
    }
    ? I
    : never
  : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Update: infer U
    }
    ? U
    : never
  : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
  ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
  : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
  ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
  : never

export const Constants = {
  "graphql_public": {
          Enums: {
            
          }
        },"public": {
          Enums: {
            
          }
        }
} as const
