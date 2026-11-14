/**
 * 由 scripts/gen-api.mjs 自动生成（openapi-typescript）。
 * 请勿手改；后端接口变更后运行 pnpm gen:api 重新生成。
 */
export interface paths {
    "/api/v1/auth/login": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Login */
        post: operations["login_api_v1_auth_login_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/auth/me": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Me */
        get: operations["me_api_v1_auth_me_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/roles": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Roles */
        get: operations["roles_api_v1_roles_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List Projects */
        get: operations["list_projects_api_v1_projects_get"];
        put?: never;
        /** Create Project */
        post: operations["create_project_api_v1_projects_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{project_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Project */
        get: operations["get_project_api_v1_projects__project_id__get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        /** Update Project */
        patch: operations["update_project_api_v1_projects__project_id__patch"];
        trace?: never;
    };
    "/api/v1/projects/{project_id}/members": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List Members */
        get: operations["list_members_api_v1_projects__project_id__members_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/projects/{project_id}/members/{user_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Set Member */
        put: operations["set_member_api_v1_projects__project_id__members__user_id__put"];
        post?: never;
        /** Remove Member */
        delete: operations["remove_member_api_v1_projects__project_id__members__user_id__delete"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/agent/sessions": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Create Session */
        post: operations["create_session_api_v1_agent_sessions_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/agent/sessions/{session_id}/messages": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Messages */
        get: operations["get_messages_api_v1_agent_sessions__session_id__messages_get"];
        put?: never;
        /** Post Message */
        post: operations["post_message_api_v1_agent_sessions__session_id__messages_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/agent/sessions/{session_id}/interrupt": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Interrupt */
        post: operations["interrupt_api_v1_agent_sessions__session_id__interrupt_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/events/agent/{session_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Events */
        get: operations["events_api_v1_events_agent__session_id__get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/api-definitions": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** 列出项目下的 API 接口定义 */
        get: operations["get_api_definition_list_api_v1_api_definitions_get"];
        put?: never;
        /** 创建 API 接口定义（request 为 §7.1 请求对象；name+project 唯一） */
        post: operations["post_api_definition_create_api_v1_api_definitions_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/api-definitions/{definition_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** 获取单个 API 接口定义 */
        get: operations["get_api_definition_get_api_v1_api_definitions__definition_id__get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        /** 更新 API 接口定义（乐观锁：version 不匹配 → 409 conflict） */
        patch: operations["patch_api_definition_update_api_v1_api_definitions__definition_id__patch"];
        trace?: never;
    };
    "/api/v1/envs": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** 列出项目下的测试环境 */
        get: operations["get_env_list_api_v1_envs_get"];
        put?: never;
        /** 在项目中创建测试环境（含 base_url 等变量，S0 仅存储） */
        post: operations["post_env_create_api_v1_envs_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/envs/{env_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** 删除测试环境（不可逆；回收站 1A 起） */
        delete: operations["delete_env_delete_api_v1_envs__env_id__delete"];
        options?: never;
        head?: never;
        /** 修改测试环境（名称/顺序/变量） */
        patch: operations["patch_env_update_api_v1_envs__env_id__patch"];
        trace?: never;
    };
    "/api/v1/model-cfgs": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** 列出已登记的模型（api_key 打码回显；全局共享池） */
        get: operations["get_model_cfg_list_api_v1_model_cfgs_get"];
        put?: never;
        /** 登记一个模型服务（OpenAI 兼容/Anthropic），api_key 将加密保存 */
        post: operations["post_model_cfg_create_api_v1_model_cfgs_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/model-cfgs/{cfg_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** 删除模型（仅系统管理员） */
        delete: operations["delete_model_cfg_delete_api_v1_model_cfgs__cfg_id__delete"];
        options?: never;
        head?: never;
        /** 修改模型配置；api_key 留空表示保留原密钥 */
        patch: operations["patch_model_cfg_update_api_v1_model_cfgs__cfg_id__patch"];
        trace?: never;
    };
    "/api/v1/model-cfgs/{cfg_id}/probe": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 连通性探测：GET {base_url}/models 计延迟，回填 probe_result */
        post: operations["post_model_cfg_probe_api_v1_model_cfgs__cfg_id__probe_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/healthz": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Healthz */
        get: operations["healthz_api_v1_healthz_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
}
export type webhooks = Record<string, never>;
export interface components {
    schemas: {
        /** ApiDefCreateIn */
        ApiDefCreateIn: {
            /** Project Id */
            project_id: string;
            /** Name */
            name: string;
            /** Method */
            method: string;
            /** Path */
            path: string;
            request?: components["schemas"]["RequestObject"] | null;
            /** Module Id */
            module_id?: string | null;
        };
        /** ApiDefOut */
        ApiDefOut: {
            /** Id */
            id: string;
            /** Project Id */
            project_id: string;
            /** Module Id */
            module_id?: string | null;
            /** Name */
            name: string;
            /** Method */
            method: string;
            /** Path */
            path: string;
            /** Request */
            request?: {
                [key: string]: unknown;
            } | null;
            /**
             * Status
             * @default draft
             */
            status: string;
            /**
             * Version
             * @default 1
             */
            version: number;
            /**
             * Produced
             * @default []
             */
            produced: components["schemas"]["ProducedRef"][];
        };
        /** Assertion */
        Assertion: {
            /** Type */
            type: string;
            /** Path */
            path?: string | null;
            /** Expected */
            expected?: unknown;
            /** Timeout Ms */
            timeout_ms?: number | null;
        };
        /** CfgCreateIn */
        CfgCreateIn: {
            /** Name */
            name: string;
            /**
             * Model Type
             * @default CHAT
             * @enum {string}
             */
            model_type: "CHAT" | "EMBEDDING";
            /**
             * Protocol
             * @default OPENAI_COMPAT
             * @enum {string}
             */
            protocol: "OPENAI_COMPAT" | "ANTHROPIC";
            /** Base Url */
            base_url: string;
            /** Model Name */
            model_name: string;
            /**
             * Api Key
             * @default
             */
            api_key: string;
            /**
             * Context Window
             * @default 32768
             */
            context_window: number;
            /**
             * Max Output
             * @default 4096
             */
            max_output: number;
            /**
             * Supports Thinking
             * @default false
             */
            supports_thinking: boolean;
            /** Thinking Levels */
            thinking_levels?: string[] | null;
            /**
             * Supports Vision
             * @default false
             */
            supports_vision: boolean;
            /**
             * Supports Tools
             * @default true
             */
            supports_tools: boolean;
            /** Temperature Default */
            temperature_default?: number | null;
            /**
             * Enabled
             * @default true
             */
            enabled: boolean;
            /**
             * Is Default
             * @default false
             */
            is_default: boolean;
        };
        /** CfgOut */
        CfgOut: {
            /** Id */
            id: string;
            /** Name */
            name: string;
            /** Model Type */
            model_type: string;
            /** Protocol */
            protocol: string;
            /** Base Url */
            base_url: string;
            /** Model Name */
            model_name: string;
            /** Api Key Masked */
            api_key_masked: string;
            /** Context Window */
            context_window: number;
            /** Max Output */
            max_output: number;
            /** Supports Thinking */
            supports_thinking: boolean;
            /** Thinking Levels */
            thinking_levels?: string[] | null;
            /** Supports Vision */
            supports_vision: boolean;
            /** Supports Tools */
            supports_tools: boolean;
            /** Temperature Default */
            temperature_default?: number | null;
            /** Enabled */
            enabled: boolean;
            /** Is Default */
            is_default: boolean;
            /** Probe Result */
            probe_result?: {
                [key: string]: unknown;
            } | null;
        };
        /** EnvCreateIn */
        EnvCreateIn: {
            /** Project Id */
            project_id: string;
            /** Name */
            name: string;
            /**
             * Position
             * @default 0
             */
            position: number;
            /** Config */
            config?: {
                [key: string]: unknown;
            } | null;
        };
        /** EnvOut */
        EnvOut: {
            /** Id */
            id: string;
            /** Project Id */
            project_id: string;
            /** Name */
            name: string;
            /**
             * Position
             * @default 0
             */
            position: number;
            /** Config */
            config?: {
                [key: string]: unknown;
            } | null;
        };
        /** HTTPValidationError */
        HTTPValidationError: {
            /** Detail */
            detail?: components["schemas"]["ValidationError"][];
        };
        /** InterruptIn */
        InterruptIn: {
            /** Run Id */
            run_id: string;
        };
        /** LoginIn */
        LoginIn: {
            /** Account */
            account: string;
            /** Password */
            password: string;
        };
        /** LoginOut */
        LoginOut: {
            /** Token */
            token: string;
            user: components["schemas"]["UserOut"];
        };
        /** MemberIn */
        MemberIn: {
            /** Role Code */
            role_code: string;
        };
        /** MessageIn */
        MessageIn: {
            /** Content */
            content: string;
        };
        /**
         * OkOut
         * @description 通用无害返回（删除/ack）：响应模型必须是具体类，不能是裸 BaseModel。
         */
        OkOut: {
            /**
             * Ok
             * @default true
             */
            ok: boolean;
        };
        /** ProbeOut */
        ProbeOut: {
            /** Ok */
            ok: boolean;
            /**
             * Latency Ms
             * @default 0
             */
            latency_ms: number;
            /**
             * Capabilities
             * @default {}
             */
            capabilities: {
                [key: string]: unknown;
            };
            /** Error */
            error?: string | null;
            /** Probe Result */
            probe_result?: {
                [key: string]: unknown;
            } | null;
        };
        /** ProducedRef */
        ProducedRef: {
            /** Kind */
            kind: string;
            /** Id */
            id: string;
            /** Name */
            name: string;
            /** Link */
            link: string;
        };
        /** ProjectIn */
        ProjectIn: {
            /** Name */
            name: string;
            /** Description */
            description?: string | null;
        };
        /** ProjectOut */
        ProjectOut: {
            /** Id */
            id: string;
            /** Name */
            name: string;
            /** Description */
            description?: string | null;
            /**
             * Status
             * @default normal
             */
            status: string;
            /** My Role */
            my_role?: string | null;
        };
        /** ProjectUpdateIn */
        ProjectUpdateIn: {
            /** Name */
            name?: string | null;
            /** Description */
            description?: string | null;
        };
        /** RequestBody */
        RequestBody: {
            /**
             * Type
             * @default none
             * @enum {string}
             */
            type: "none" | "json" | "text" | "form";
            /** Content */
            content?: string | null;
        };
        /**
         * RequestObject
         * @description §7.1 请求对象（S0：执行在 1A，存储与校验在 S0）。
         */
        RequestObject: {
            /**
             * Method
             * @enum {string}
             */
            method: "GET" | "POST" | "PUT" | "DELETE" | "PATCH" | "HEAD" | "OPTIONS";
            /** Url */
            url: string;
            /**
             * Params
             * @default []
             */
            params: string[][];
            /**
             * Headers
             * @default []
             */
            headers: string[][];
            /**
             * @default {
             *       "type": "none"
             *     }
             */
            body: components["schemas"]["RequestBody"];
            /**
             * Timeout Ms
             * @default 10000
             */
            timeout_ms: number;
            /**
             * Assertions
             * @default []
             */
            assertions: components["schemas"]["Assertion"][];
        };
        /** SessionIn */
        SessionIn: {
            /** Project Id */
            project_id: string;
            /** Model Id */
            model_id?: string | null;
            /**
             * Thinking
             * @default medium
             * @enum {string}
             */
            thinking: "off" | "low" | "medium" | "high";
            /**
             * Mode
             * @default ASK
             * @enum {string}
             */
            mode: "PLAN" | "ASK" | "FULL";
        };
        /** UserOut */
        UserOut: {
            /** Id */
            id: string;
            /** Account */
            account: string;
            /** Name */
            name: string;
            /** Email */
            email?: string | null;
            /**
             * Is System Admin
             * @default false
             */
            is_system_admin: boolean;
            /**
             * Status
             * @default active
             */
            status: string;
        };
        /** ValidationError */
        ValidationError: {
            /** Location */
            loc: (string | number)[];
            /** Message */
            msg: string;
            /** Error Type */
            type: string;
            /** Input */
            input?: unknown;
            /** Context */
            ctx?: Record<string, never>;
        };
        /** api_definition_update_body */
        api_definition_update_body: {
            /** Project Id */
            project_id: string;
            /** Name */
            name?: string | null;
            /** Path */
            path?: string | null;
            request?: components["schemas"]["RequestObject"] | null;
            /** Version */
            version: number;
        };
        /** env_delete_body */
        env_delete_body: {
            /** Project Id */
            project_id: string;
        };
        /** env_update_body */
        env_update_body: {
            /** Project Id */
            project_id: string;
            /** Name */
            name?: string | null;
            /** Position */
            position?: number | null;
            /** Config */
            config?: {
                [key: string]: unknown;
            } | null;
        };
        /** model_cfg_delete_body */
        model_cfg_delete_body: Record<string, never>;
        /** model_cfg_probe_body */
        model_cfg_probe_body: Record<string, never>;
        /** model_cfg_update_body */
        model_cfg_update_body: {
            /** Name */
            name?: string | null;
            /** Base Url */
            base_url?: string | null;
            /** Model Name */
            model_name?: string | null;
            /** Api Key */
            api_key?: string | null;
            /** Context Window */
            context_window?: number | null;
            /** Max Output */
            max_output?: number | null;
            /** Supports Thinking */
            supports_thinking?: boolean | null;
            /** Thinking Levels */
            thinking_levels?: string[] | null;
            /** Supports Vision */
            supports_vision?: boolean | null;
            /** Supports Tools */
            supports_tools?: boolean | null;
            /** Temperature Default */
            temperature_default?: number | null;
            /** Enabled */
            enabled?: boolean | null;
            /** Is Default */
            is_default?: boolean | null;
        };
    };
    responses: never;
    parameters: never;
    requestBodies: never;
    headers: never;
    pathItems: never;
}
export type $defs = Record<string, never>;
export interface operations {
    login_api_v1_auth_login_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["LoginIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["LoginOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    me_api_v1_auth_me_get: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["UserOut"];
                };
            };
        };
    };
    roles_api_v1_roles_get: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: unknown;
                    };
                };
            };
        };
    };
    list_projects_api_v1_projects_get: {
        parameters: {
            query?: {
                cursor?: string | null;
                size?: number;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: unknown;
                    };
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    create_project_api_v1_projects_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ProjectIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProjectOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_project_api_v1_projects__project_id__get: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                project_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProjectOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    update_project_api_v1_projects__project_id__patch: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                project_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ProjectUpdateIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProjectOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    list_members_api_v1_projects__project_id__members_get: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                project_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: unknown;
                    };
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    set_member_api_v1_projects__project_id__members__user_id__put: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                project_id: string;
                user_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["MemberIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: unknown;
                    };
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    remove_member_api_v1_projects__project_id__members__user_id__delete: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                project_id: string;
                user_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: unknown;
                    };
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    create_session_api_v1_agent_sessions_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["SessionIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: unknown;
                    };
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_messages_api_v1_agent_sessions__session_id__messages_get: {
        parameters: {
            query?: {
                cursor?: number;
                size?: number;
            };
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: unknown;
                    };
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_message_api_v1_agent_sessions__session_id__messages_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["MessageIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            202: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: unknown;
                    };
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    interrupt_api_v1_agent_sessions__session_id__interrupt_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["InterruptIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: unknown;
                    };
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    events_api_v1_events_agent__session_id__get: {
        parameters: {
            query?: {
                cursor?: number | null;
            };
            header?: never;
            path: {
                session_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": unknown;
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_api_definition_list_api_v1_api_definitions_get: {
        parameters: {
            query: {
                project_id: string;
                cursor?: string | null;
                size?: number;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": unknown;
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_api_definition_create_api_v1_api_definitions_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ApiDefCreateIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ApiDefOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_api_definition_get_api_v1_api_definitions__definition_id__get: {
        parameters: {
            query: {
                project_id: string;
            };
            header?: never;
            path: {
                definition_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ApiDefOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    patch_api_definition_update_api_v1_api_definitions__definition_id__patch: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                definition_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["api_definition_update_body"] | null;
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ApiDefOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_env_list_api_v1_envs_get: {
        parameters: {
            query: {
                project_id: string;
                cursor?: string | null;
                size?: number;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": unknown;
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_env_create_api_v1_envs_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["EnvCreateIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["EnvOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    delete_env_delete_api_v1_envs__env_id__delete: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                env_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["env_delete_body"] | null;
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["OkOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    patch_env_update_api_v1_envs__env_id__patch: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                env_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["env_update_body"] | null;
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["EnvOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_model_cfg_list_api_v1_model_cfgs_get: {
        parameters: {
            query?: {
                model_type?: ("CHAT" | "EMBEDDING") | null;
                cursor?: string | null;
                size?: number;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": unknown;
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_model_cfg_create_api_v1_model_cfgs_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["CfgCreateIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CfgOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    delete_model_cfg_delete_api_v1_model_cfgs__cfg_id__delete: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                cfg_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["model_cfg_delete_body"] | null;
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["OkOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    patch_model_cfg_update_api_v1_model_cfgs__cfg_id__patch: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                cfg_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["model_cfg_update_body"] | null;
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CfgOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_model_cfg_probe_api_v1_model_cfgs__cfg_id__probe_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                cfg_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["model_cfg_probe_body"] | null;
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProbeOut"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    healthz_api_v1_healthz_get: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: string;
                    };
                };
            };
        };
    };
}
