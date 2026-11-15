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
    "/api/v1/agent/tools": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * List Agent Tools
         * @description 工具元数据（§12.3 试验台）：与 Agent 可见性同一过滤器，READONLY 成员不见写工具。
         */
        get: operations["list_agent_tools_api_v1_agent_tools_get"];
        put?: never;
        post?: never;
        delete?: never;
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
    "/api/v1/events/run/{run_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Run Events */
        get: operations["run_events_api_v1_events_run__run_id__get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/api-cases": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** 列出接口用例（默认不含回收站；recycled=true 只看已回收） */
        get: operations["get_api_case_list_api_v1_api_cases_get"];
        put?: never;
        /** 在接口定义下创建用例（request 为按键覆盖层，缺省=完全继承定义；assertions 追加在定义断言后；可绑数据集） */
        post: operations["post_api_case_create_api_v1_api_cases_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/api-cases/{case_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** 获取用例详情（含 effective_request 合并结果） */
        get: operations["get_api_case_get_api_v1_api_cases__case_id__get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        /** 更新用例（request 覆盖层按键合并进已存覆盖；assertions 整体替换；dataset_set=true 才动数据集，可解绑传 null） */
        patch: operations["patch_api_case_update_api_v1_api_cases__case_id__patch"];
        trace?: never;
    };
    "/api/v1/api-cases/{case_id}/delete": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 把用例放入回收站（软删；已回收再删 404；被未回收场景引用时 409 并列出引用者，确认要连带断掉这些步骤才带 force） */
        post: operations["post_api_case_delete_api_v1_api_cases__case_id__delete_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/api-cases/{case_id}/restore": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 从回收站恢复用例 */
        post: operations["post_api_case_restore_api_v1_api_cases__case_id__restore_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/api-cases/{case_id}/purge": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 彻底删除回收站中的用例（物理删除，不可恢复） */
        post: operations["post_api_case_purge_api_v1_api_cases__case_id__purge_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/datasets": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** 列出项目数据集（含列头与全量行数据） */
        get: operations["get_data_set_list_api_v1_datasets_get"];
        put?: never;
        /** 创建数据集（columns 列头 + rows 二维数组；每行长度必须等于列数；name 项目内唯一） */
        post: operations["post_data_set_create_api_v1_datasets_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/datasets/{dataset_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        /** 整表覆盖数据集（columns/rows 全量替换——表格编辑器保存即调它） */
        patch: operations["patch_data_set_update_api_v1_datasets__dataset_id__patch"];
        trace?: never;
    };
    "/api/v1/datasets/{dataset_id}/delete": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 删除数据集（被未回收用例引用时 409，先解绑或回收用例；用例即使已回收，只要它还被未回收场景引用也 409） */
        post: operations["post_data_set_delete_api_v1_datasets__dataset_id__delete_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/api-modules": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** 整棵接口模块树（默认不含回收站；include_recycled=true 时 recycled 数组返回回收根节点） */
        get: operations["get_api_module_tree_api_v1_api_modules_get"];
        put?: never;
        /** 新建接口模块（同父重名 409） */
        post: operations["post_api_module_create_api_v1_api_modules_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/api-modules/{module_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        /** 改名/排序/移动模块（parent_id 显式传入即移动，null=移到根；成环 400） */
        patch: operations["patch_api_module_update_api_v1_api_modules__module_id__patch"];
        trace?: never;
    };
    "/api/v1/api-modules/{module_id}/delete": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 把模块连子孙放入回收站（软删；接口不删，恢复后原样回归） */
        post: operations["post_api_module_delete_api_v1_api_modules__module_id__delete_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/api-modules/{module_id}/purge": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 彻底删除回收站中的模块（连子孙一起物理删除；其下接口改为未分类，不连带删除；不可恢复） */
        post: operations["post_api_module_purge_api_v1_api_modules__module_id__purge_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/api-modules/{module_id}/restore": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 从回收站恢复模块（子孙一并回归） */
        post: operations["post_api_module_restore_api_v1_api_modules__module_id__restore_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/runs": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** 分页查询运行记录（列表不带响应体；过滤 subject_id/subject_type/trigger/status） */
        get: operations["get_run_record_list_api_v1_runs_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/runs/{run_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** 单条运行记录详情（含请求/响应快照与断言明细） */
        get: operations["get_run_get_api_v1_runs__run_id__get"];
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
    "/api/v1/api-definitions/{definition_id}/delete": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 接口定义放入回收站（软删；用例不删，随定义整体不可达，restore 原样回归） */
        post: operations["post_api_definition_delete_api_v1_api_definitions__definition_id__delete_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/api-definitions/{definition_id}/purge": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 彻底删除回收站中的接口定义（物理删除，连带其用例；接口名随之释放，不可恢复） */
        post: operations["post_api_definition_purge_api_v1_api_definitions__definition_id__purge_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/api-definitions/{definition_id}/restore": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 从回收站恢复接口定义 */
        post: operations["post_api_definition_restore_api_v1_api_definitions__definition_id__restore_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/api-debug": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 单接口调试：真实发送请求并评估断言（对目标系统有外部副作用；返回全量响应与断言明细） */
        post: operations["post_api_debug_api_v1_api_debug_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/audit": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** 查询审计日志（入口 http/agent/schedule + 动作 + 成败筛选；最新在前） */
        get: operations["get_audit_list_api_v1_audit_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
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
    "/api/v1/envs/global-config": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** 读取项目级全局配置（变量/请求头/断言/提取四类作用域） */
        get: operations["get_global_config_get_api_v1_envs_global_config_get"];
        put?: never;
        /** 覆盖式保存某一作用域的全局配置（整段提交，不做增量合并） */
        post: operations["post_global_config_update_api_v1_envs_global_config_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/artifacts/{run_id}/{name}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** 下载运行制品原始字节（响应体快照/日志/截图；报告页制品入口） */
        get: operations["get_artifact_download_api_v1_artifacts__run_id___name__get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/reports": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** 报告中心列表：时间/场景/对象类型/触发/执行人/环境/结果筛选，默认不含调试运行 */
        get: operations["get_report_list_api_v1_reports_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/reports/{run_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** 报告详情：概要 + summary_graph 快照 + 步骤摘要（数据集步带 pass_rows/total_rows）+ 制品 */
        get: operations["get_report_get_api_v1_reports__run_id__get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/reports/{run_id}/steps": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** 报告步骤明细：步骤 detail 全量（request/response/断言/logs）+ vars_snapshot */
        get: operations["get_report_step_detail_api_v1_reports__run_id__steps_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/project-member-candidates": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** 按账号/姓名在项目范围内查找可添加为用户（返回 id/account/name/is_member，不含平台字段） */
        get: operations["get_project_member_candidates_api_v1_project_member_candidates_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/system/users": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** 分页列出平台用户（仅系统管理员可见） */
        get: operations["get_user_list_api_v1_system_users_get"];
        put?: never;
        /** 创建平台用户（仅系统管理员；密码只存哈希） */
        post: operations["post_user_create_api_v1_system_users_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/system/users/{user_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        /** 修改用户资料或重置密码（仅系统管理员；审计不落密码） */
        patch: operations["patch_user_update_api_v1_system_users__user_id__patch"];
        trace?: never;
    };
    "/api/v1/system/users/{user_id}/status": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 启用/禁用平台用户（禁用即刻生效：登录拒绝且旧 token 失效） */
        post: operations["post_user_status_api_v1_system_users__user_id__status_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/auth/password": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 修改自己的登录密码（任何认证用户；需提供旧密码） */
        post: operations["post_password_change_self_api_v1_auth_password_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/role-templates": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** 列出内置角色模板（成员管理下拉数据源；任何认证用户可见） */
        get: operations["get_role_template_list_api_v1_role_templates_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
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
    "/api/v1/scenario-modules": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** 整棵场景模块树（默认不含回收站；include_recycled=true 时 recycled 数组返回回收根节点） */
        get: operations["get_scenario_module_tree_api_v1_scenario_modules_get"];
        put?: never;
        /** 新建场景模块（同父重名 409；根层重名同样 409——MySQL 唯一键不判等 NULL，根层由服务层自查） */
        post: operations["post_scenario_module_create_api_v1_scenario_modules_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/scenario-modules/{module_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        /** 改名/排序/移动场景模块（parent_id 显式传入即移动，null=移到根；成环 400） */
        patch: operations["patch_scenario_module_update_api_v1_scenario_modules__module_id__patch"];
        trace?: never;
    };
    "/api/v1/scenario-modules/{module_id}/delete": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 把场景模块连子孙放入回收站（软删；场景不删，恢复后原样回归） */
        post: operations["post_scenario_module_delete_api_v1_scenario_modules__module_id__delete_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/scenario-modules/{module_id}/restore": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 从回收站恢复场景模块（子孙一并回归） */
        post: operations["post_scenario_module_restore_api_v1_scenario_modules__module_id__restore_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/scenario-modules/{module_id}/purge": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 彻底删除回收站中的场景模块（连子孙一起物理删除；其下场景改为未分类，不连带删除；不可恢复） */
        post: operations["post_scenario_module_purge_api_v1_scenario_modules__module_id__purge_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/scenarios": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** 列出项目下的场景（默认不含回收站；recycled=true 只看已回收；最近结果来自冗余列，不 N+1 查运行记录） */
        get: operations["get_scenario_list_api_v1_scenarios_get"];
        put?: never;
        /** 创建场景（step_graph 过 step_graph 协议校验：有 issue → 422 validation_error + details.issues；同项目重名 409） */
        post: operations["post_scenario_create_api_v1_scenarios_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/scenarios/{scenario_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** 获取场景详情（含 live issues：打开老场景即能看见校验问题，不必等保存报错） */
        get: operations["get_scenario_get_api_v1_scenarios__scenario_id__get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        /** 更新场景（乐观锁：version 不匹配 → 409 conflict + details.current_version；成功则 version+=1、重算 step_count、记 updated_by） */
        patch: operations["patch_scenario_update_api_v1_scenarios__scenario_id__patch"];
        trace?: never;
    };
    "/api/v1/scenarios/{scenario_id}/delete": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 把场景放入回收站（软删；已回收再删 404） */
        post: operations["post_scenario_delete_api_v1_scenarios__scenario_id__delete_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/scenarios/{scenario_id}/restore": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 从回收站恢复场景 */
        post: operations["post_scenario_restore_api_v1_scenarios__scenario_id__restore_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/scenarios/{scenario_id}/purge": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 彻底删除回收站中的场景（物理删除，不可恢复；须逐字确认场景名） */
        post: operations["post_scenario_purge_api_v1_scenarios__scenario_id__purge_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/scenarios/{scenario_id}/duplicate": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 复制场景（step_graph/variables/priority 原样；新场景名默认加「- 副本」后缀，可覆盖） */
        post: operations["post_scenario_duplicate_api_v1_scenarios__scenario_id__duplicate_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/scenario-batch-move": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 批量移动场景到某模块（module_id=None 移到根/未分类；回收站中的场景被拒 404） */
        post: operations["post_scenario_batch_move_api_v1_scenario_batch_move_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/scenario-references": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** 查引用某用例/接口定义的未回收场景（含命中步骤 key 列表；供接口详情「场景引用」Tab） */
        get: operations["get_scenario_references_api_v1_scenario_references_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/scenarios/{scenario_id}/run": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 执行场景：建 queued run 并投递给 worker（inline 档为同进程协程）；trigger 由入口自动决定（HTTP=manual，Agent=agent），调用方不可自选 */
        post: operations["post_scenario_run_api_v1_scenarios__scenario_id__run_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/scenarios/{scenario_id}/debug": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 调试场景：跑**传入**的 step_graph（未保存也许可 debug，§11.5.6）；trigger=debug，图随 run 行快照自包含，不回写「最近结果」 */
        post: operations["post_scenario_debug_api_v1_scenarios__scenario_id__debug_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/runs/{run_id}/cancel": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 取消执行中的 run：置取消旗（步骤边界生效，§8.2）；已完成步骤保留可读 */
        post: operations["post_run_cancel_api_v1_runs__run_id__cancel_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/runs/{run_id}/rerun-step": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 单步重跑：从来源 run 的落库快照重建上下文只跑该步（§8.3）；同步等待，响应即终态；明细缺失 409 snapshot_missing */
        post: operations["post_run_rerun_step_api_v1_runs__run_id__rerun_step_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/search-assets": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** 全局快捷查找：按名称/路径关键词搜接口定义、用例、场景、元素、UI 用例（Ctrl+K，§11.4.19；一期 MySQL LIKE，§9.10） */
        get: operations["get_search_assets_api_v1_search_assets_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/ui-modules": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** 整棵 UI 模块树（默认不含回收站；include_recycled=true 时 recycled 数组返回回收根节点）；count=直属未回收元素+用例，element_count/case_count 分开给 */
        get: operations["get_ui_module_tree_api_v1_ui_modules_get"];
        put?: never;
        /** 新建 UI 模块（同父重名 409；根层重名同样 409——MySQL 唯一键不判等 NULL，根层由服务层自查） */
        post: operations["post_ui_module_create_api_v1_ui_modules_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/ui-modules/{module_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        /** 改名/排序/移动 UI 模块（parent_id 显式传入即移动，null=移到根；成环 400） */
        patch: operations["patch_ui_module_update_api_v1_ui_modules__module_id__patch"];
        trace?: never;
    };
    "/api/v1/ui-modules/{module_id}/delete": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 把 UI 模块连子孙放入回收站（软删；元素与用例都不删，恢复后原样回归） */
        post: operations["post_ui_module_delete_api_v1_ui_modules__module_id__delete_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/ui-modules/{module_id}/restore": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 从回收站恢复 UI 模块（子孙一并回归） */
        post: operations["post_ui_module_restore_api_v1_ui_modules__module_id__restore_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/ui-modules/{module_id}/purge": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 彻底删除回收站中的 UI 模块（连子孙一起物理删除；其下元素与用例改为未分类，不连带删除；不可恢复；须逐字确认模块名） */
        post: operations["post_ui_module_purge_api_v1_ui_modules__module_id__purge_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/ui-cases": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** 列出项目下的 UI 用例（默认不含回收站；§11.5.4 六列的最近结果读冗余列，不 N+1 查 run_record） */
        get: operations["get_ui_case_list_api_v1_ui_cases_get"];
        put?: never;
        /** 创建 UI 用例（steps 过 §7.2 协议校验 + 元素引用完整性：不过 → 422；同项目重名 409） */
        post: operations["post_ui_case_create_api_v1_ui_cases_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/ui-cases/{case_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** 获取 UI 用例详情（含 live issues：打开老用例就看得见校验问题，不必等保存 422） */
        get: operations["get_ui_case_get_api_v1_ui_cases__case_id__get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        /** 更新 UI 用例（改 steps 时重过两道门并重算 step_count；无乐观锁，R104 与 ApiCase 对齐） */
        patch: operations["patch_ui_case_update_api_v1_ui_cases__case_id__patch"];
        trace?: never;
    };
    "/api/v1/ui-cases/{case_id}/delete": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 把 UI 用例放入回收站（软删；已回收再删 404） */
        post: operations["post_ui_case_delete_api_v1_ui_cases__case_id__delete_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/ui-cases/{case_id}/restore": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 从回收站恢复 UI 用例（回收期间名字被占 → 409，不静默改名） */
        post: operations["post_ui_case_restore_api_v1_ui_cases__case_id__restore_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/ui-cases/{case_id}/purge": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 彻底删除回收站中的 UI 用例（物理删除，不可恢复；须逐字确认用例名） */
        post: operations["post_ui_case_purge_api_v1_ui_cases__case_id__purge_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/ui-case-references": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** 查引用这些 UI 用例的未回收场景（含命中步骤 key；供用例详情「场景引用」与 T10 删除保护） */
        get: operations["get_ui_case_references_api_v1_ui_case_references_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/ui-elements": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** 列出项目下的元素（默认不含回收站；recycled=true 只看已回收；used_by=未回收 UI 用例引用数，与删除拦截同源，批量一次算不 N+1） */
        get: operations["get_ui_element_list_api_v1_ui_elements_get"];
        put?: never;
        /** 新建元素（同项目重名含回收站墓碑 → 409 name_exists；定位器类型限 5 种，R100/D2） */
        post: operations["post_ui_element_create_api_v1_ui_elements_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/ui-elements/{element_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** 获取元素详情（回收站中的元素 404；used_by 与删除拦截同源） */
        get: operations["get_ui_element_get_api_v1_ui_elements__element_id__get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        /** 改元素（改名/定位器/备注/移动模块/可见性）。**有引用时改 locator_type 或 locator → 409 referenced_by_case**：用例的 steps 不存定位器副本，改了等于静默改写别人的用例 */
        patch: operations["patch_ui_element_update_api_v1_ui_elements__element_id__patch"];
        trace?: never;
    };
    "/api/v1/ui-elements/{element_id}/delete": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 把元素放入回收站（软删；被未回收 UI 用例引用 → 409 referenced_by_case + 用例清单，R106） */
        post: operations["post_ui_element_delete_api_v1_ui_elements__element_id__delete_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/ui-elements/{element_id}/restore": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 从回收站恢复元素（同名已被别人占走 → 409 name_exists，不静默改名） */
        post: operations["post_ui_element_restore_api_v1_ui_elements__element_id__restore_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/ui-elements/{element_id}/purge": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** 彻底删除回收站中的元素（物理删除；被引用同样硬拦；须逐字确认元素名） */
        post: operations["post_ui_element_purge_api_v1_ui_elements__element_id__purge_post"];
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
        /**
         * ApiDebugIn
         * @description 调试入参：definition_id / request 二选一；variables 为调试临时最高优先级层。
         */
        ApiDebugIn: {
            /** Project Id */
            project_id: string;
            /** Definition Id */
            definition_id?: string | null;
            request?: components["schemas"]["RequestObject"] | null;
            /** Case Id */
            case_id?: string | null;
            /** Env Id */
            env_id?: string | null;
            /**
             * Variables
             * @default {}
             */
            variables: {
                [key: string]: string;
            };
            /** Subject Definition Id */
            subject_definition_id?: string | null;
        };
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
            /**
             * Project Public
             * @default true
             */
            project_public: boolean;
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
            /** Owner Id */
            owner_id?: string | null;
            /**
             * Project Public
             * @default true
             */
            project_public: boolean;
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
            /** Code */
            code?: string | null;
        };
        /** CaseCreateIn */
        CaseCreateIn: {
            /** Project Id */
            project_id: string;
            /** Definition Id */
            definition_id: string;
            /** Name */
            name: string;
            /**
             * Priority
             * @default P2
             */
            priority: string;
            request?: components["schemas"]["CaseOverlay"] | null;
            /**
             * Assertions
             * @default []
             */
            assertions: components["schemas"]["Assertion"][];
            /** Dataset Id */
            dataset_id?: string | null;
            /**
             * Sort
             * @default 0
             */
            sort: number;
            /**
             * Project Public
             * @default true
             */
            project_public: boolean;
        };
        /** CaseOut */
        CaseOut: {
            /** Id */
            id: string;
            /** Project Id */
            project_id: string;
            /** Definition Id */
            definition_id: string;
            /** Name */
            name: string;
            /** Priority */
            priority: string;
            /** Request */
            request?: {
                [key: string]: unknown;
            } | null;
            /**
             * Assertions
             * @default []
             */
            assertions: {
                [key: string]: unknown;
            }[];
            /** Dataset Id */
            dataset_id?: string | null;
            /**
             * Sort
             * @default 0
             */
            sort: number;
            /** Owner Id */
            owner_id?: string | null;
            /**
             * Project Public
             * @default true
             */
            project_public: boolean;
            /**
             * Status
             * @default normal
             */
            status: string;
            /** Effective Request */
            effective_request?: {
                [key: string]: unknown;
            } | null;
            /**
             * Produced
             * @default []
             */
            produced: components["schemas"]["ProducedRef"][];
        };
        /**
         * CaseOverlay
         * @description 用例对定义的按键覆盖层：缺省键 = 继承定义。
         */
        CaseOverlay: {
            /** Method */
            method?: ("GET" | "POST" | "PUT" | "DELETE" | "PATCH" | "HEAD" | "OPTIONS") | null;
            /** Url */
            url?: string | null;
            /** Params */
            params?: string[][] | null;
            /** Headers */
            headers?: string[][] | null;
            body?: components["schemas"]["RequestBody"] | null;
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
        /** DatasetCreateIn */
        DatasetCreateIn: {
            /** Project Id */
            project_id: string;
            /** Name */
            name: string;
            /** Columns */
            columns: string[];
            /** Rows */
            rows: string[][];
        };
        /** DatasetOut */
        DatasetOut: {
            /** Id */
            id: string;
            /** Project Id */
            project_id: string;
            /** Name */
            name: string;
            /** Columns */
            columns: string[];
            /** Rows */
            rows: string[][];
            /**
             * Row Count
             * @default 0
             */
            row_count: number;
            /**
             * Used By
             * @default 0
             */
            used_by: number;
            /**
             * Scenario Held
             * @default false
             */
            scenario_held: boolean;
            /**
             * Produced
             * @default []
             */
            produced: components["schemas"]["ProducedRef"][];
        };
        /** DebugOut */
        DebugOut: {
            /** Run Id */
            run_id: string;
            /** Ok */
            ok: boolean;
            /** Passed */
            passed: boolean;
            /** Status */
            status?: number | null;
            /**
             * Headers
             * @default {}
             */
            headers: {
                [key: string]: string;
            };
            /** Body Text */
            body_text?: string | null;
            /**
             * Truncated
             * @default false
             */
            truncated: boolean;
            /**
             * Body Size
             * @default 0
             */
            body_size: number;
            /**
             * Elapsed Ms
             * @default 0
             */
            elapsed_ms: number;
            /** Error */
            error?: string | null;
            /**
             * Assertions
             * @default []
             */
            assertions: {
                [key: string]: unknown;
            }[];
            /** Env Name */
            env_name?: string | null;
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
        /** GlobalConfigUpdateIn */
        GlobalConfigUpdateIn: {
            /** Project Id */
            project_id: string;
            /** Scope Type */
            scope_type: string;
            /**
             * Items
             * @default []
             */
            items: string[][];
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
        /** ModuleCreateIn */
        ModuleCreateIn: {
            /** Project Id */
            project_id: string;
            /** Parent Id */
            parent_id?: string | null;
            /** Name */
            name: string;
            /**
             * Sort
             * @default 0
             */
            sort: number;
        };
        /** ModuleNode */
        ModuleNode: {
            /** Id */
            id: string;
            /** Parent Id */
            parent_id?: string | null;
            /** Name */
            name: string;
            /**
             * Sort
             * @default 0
             */
            sort: number;
            /**
             * Status
             * @default normal
             */
            status: string;
            /**
             * Count
             * @default 0
             */
            count: number;
            /**
             * Children
             * @default []
             */
            children: components["schemas"]["ModuleNode"][];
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
        /** PasswordChangeIn */
        PasswordChangeIn: {
            /** Old Password */
            old_password: string;
            /** New Password */
            new_password: string;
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
            /**
             * My Perms
             * @default []
             */
            my_perms: string[];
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
        /** RerunStepOut */
        RerunStepOut: {
            /** Run Id */
            run_id: string;
            /** Status */
            status: string;
            /** Rerun Of */
            rerun_of: string;
        };
        /** RunCancelOut */
        RunCancelOut: {
            /**
             * Ok
             * @default true
             */
            ok: boolean;
            /** Status */
            status: string;
        };
        /** RunEnqueueOut */
        RunEnqueueOut: {
            /** Run Id */
            run_id: string;
            /**
             * Status
             * @default queued
             */
            status: string;
        };
        /** ScenarioBatchMoveIn */
        ScenarioBatchMoveIn: {
            /** Project Id */
            project_id: string;
            /** Scenario Ids */
            scenario_ids: string[];
            /** Module Id */
            module_id?: string | null;
        };
        /** ScenarioCreateIn */
        ScenarioCreateIn: {
            /** Project Id */
            project_id: string;
            /** Name */
            name: string;
            /** Module Id */
            module_id?: string | null;
            /**
             * Priority
             * @default P2
             */
            priority: string;
            /** Step Graph */
            step_graph?: {
                [key: string]: unknown;
            };
            /**
             * Variables
             * @default {}
             */
            variables: {
                [key: string]: string;
            };
            /**
             * Fail Fast
             * @default true
             */
            fail_fast: boolean;
            /** Max Runtime Ms */
            max_runtime_ms?: number | null;
            /** Common Assertions */
            common_assertions?: {
                [key: string]: unknown;
            }[];
            /** Env Id */
            env_id?: string | null;
            /**
             * Project Public
             * @default true
             */
            project_public: boolean;
        };
        /** ScenarioModuleCreateIn */
        ScenarioModuleCreateIn: {
            /** Project Id */
            project_id: string;
            /** Parent Id */
            parent_id?: string | null;
            /** Name */
            name: string;
            /**
             * Sort
             * @default 0
             */
            sort: number;
        };
        /** ScenarioModuleNode */
        ScenarioModuleNode: {
            /** Id */
            id: string;
            /** Parent Id */
            parent_id?: string | null;
            /** Name */
            name: string;
            /**
             * Sort
             * @default 0
             */
            sort: number;
            /**
             * Status
             * @default normal
             */
            status: string;
            /**
             * Count
             * @default 0
             */
            count: number;
            /**
             * Children
             * @default []
             */
            children: components["schemas"]["ScenarioModuleNode"][];
        };
        /** ScenarioOut */
        ScenarioOut: {
            /** Id */
            id: string;
            /** Project Id */
            project_id: string;
            /** Module Id */
            module_id?: string | null;
            /** Name */
            name: string;
            /**
             * Status
             * @default normal
             */
            status: string;
            /**
             * Priority
             * @default P2
             */
            priority: string;
            /** Step Graph */
            step_graph?: {
                [key: string]: unknown;
            };
            /**
             * Variables
             * @default {}
             */
            variables: {
                [key: string]: string;
            };
            /**
             * Fail Fast
             * @default true
             */
            fail_fast: boolean;
            /** Max Runtime Ms */
            max_runtime_ms?: number | null;
            /** Common Assertions */
            common_assertions?: {
                [key: string]: unknown;
            }[];
            /** Env Id */
            env_id?: string | null;
            /** Owner Id */
            owner_id?: string | null;
            /**
             * Project Public
             * @default true
             */
            project_public: boolean;
            /**
             * Version
             * @default 1
             */
            version: number;
            /**
             * Step Count
             * @default 0
             */
            step_count: number;
            /** Last Run At */
            last_run_at?: string | null;
            /** Last Run Status */
            last_run_status?: string | null;
            /** Updated By */
            updated_by?: string | null;
            /** Created At */
            created_at?: string | null;
            /** Updated At */
            updated_at?: string | null;
            /**
             * Issues
             * @default []
             */
            issues: {
                [key: string]: unknown;
            }[];
            /**
             * Produced
             * @default []
             */
            produced: {
                [key: string]: string;
            }[];
        };
        /** ScenarioRefItem */
        ScenarioRefItem: {
            /** Scenario Id */
            scenario_id: string;
            /** Scenario Name */
            scenario_name: string;
            /** Step Keys */
            step_keys?: string[];
        };
        /** ScenarioReferenceItem */
        ScenarioReferenceItem: {
            /** Scenario Id */
            scenario_id: string;
            /** Scenario Name */
            scenario_name: string;
            /** Step Keys */
            step_keys: string[];
        };
        /** ScenarioReferencesOut */
        ScenarioReferencesOut: {
            /**
             * Items
             * @default []
             */
            items: components["schemas"]["ScenarioReferenceItem"][];
        };
        /** SearchAssetItem */
        SearchAssetItem: {
            /** Id */
            id: string;
            /** Name */
            name: string;
            /** Method */
            method?: string | null;
            /** Path */
            path?: string | null;
            /** Definition Id */
            definition_id?: string | null;
            /** Definition Name */
            definition_name?: string | null;
            /** Priority */
            priority?: string | null;
        };
        /** SearchAssetsOut */
        SearchAssetsOut: {
            /**
             * Definitions
             * @default []
             */
            definitions: components["schemas"]["SearchAssetItem"][];
            /**
             * Cases
             * @default []
             */
            cases: components["schemas"]["SearchAssetItem"][];
            /**
             * Scenarios
             * @default []
             */
            scenarios: components["schemas"]["SearchAssetItem"][];
            /**
             * Ui Elements
             * @default []
             */
            ui_elements: components["schemas"]["SearchAssetItem"][];
            /**
             * Ui Cases
             * @default []
             */
            ui_cases: components["schemas"]["SearchAssetItem"][];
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
        /** UiCaseCreateIn */
        UiCaseCreateIn: {
            /** Project Id */
            project_id: string;
            /** Name */
            name: string;
            /** Module Id */
            module_id?: string | null;
            /**
             * Priority
             * @default P2
             */
            priority: string;
            /**
             * Enabled
             * @default true
             */
            enabled: boolean;
            /** Steps */
            steps?: {
                [key: string]: unknown;
            }[] | null;
            /** Env Id */
            env_id?: string | null;
            /**
             * Project Public
             * @default true
             */
            project_public: boolean;
        };
        /** UiCaseOut */
        UiCaseOut: {
            /** Id */
            id: string;
            /** Project Id */
            project_id: string;
            /** Module Id */
            module_id?: string | null;
            /** Name */
            name: string;
            /**
             * Priority
             * @default P2
             */
            priority: string;
            /**
             * Enabled
             * @default true
             */
            enabled: boolean;
            /** Steps */
            steps?: {
                [key: string]: unknown;
            }[];
            /** Env Id */
            env_id?: string | null;
            /** Owner Id */
            owner_id?: string | null;
            /**
             * Project Public
             * @default true
             */
            project_public: boolean;
            /**
             * Status
             * @default normal
             */
            status: string;
            /**
             * Step Count
             * @default 0
             */
            step_count: number;
            /** Last Run At */
            last_run_at?: string | null;
            /** Last Run Status */
            last_run_status?: string | null;
            /** Updated By */
            updated_by?: string | null;
            /** Created At */
            created_at?: string | null;
            /** Updated At */
            updated_at?: string | null;
            /** Issues */
            issues?: {
                [key: string]: unknown;
            }[];
        };
        /** UiCaseRefGroup */
        UiCaseRefGroup: {
            /** Case Id */
            case_id: string;
            /**
             * Count
             * @default 0
             */
            count: number;
            /** Items */
            items?: components["schemas"]["ScenarioRefItem"][];
        };
        /** UiCaseReferencesOut */
        UiCaseReferencesOut: {
            /** Groups */
            groups?: components["schemas"]["UiCaseRefGroup"][];
            /**
             * Details Hidden
             * @default false
             */
            details_hidden: boolean;
        };
        /** UiElementCreateIn */
        UiElementCreateIn: {
            /** Project Id */
            project_id: string;
            /** Name */
            name: string;
            /** Locator Type */
            locator_type: string;
            /** Locator */
            locator: string;
            /** Module Id */
            module_id?: string | null;
            /** Comment */
            comment?: string | null;
            /**
             * Project Public
             * @default true
             */
            project_public: boolean;
        };
        /** UiElementOut */
        UiElementOut: {
            /** Id */
            id: string;
            /** Project Id */
            project_id: string;
            /** Module Id */
            module_id?: string | null;
            /** Name */
            name: string;
            /** Locator Type */
            locator_type: string;
            /** Locator */
            locator: string;
            /** Comment */
            comment?: string | null;
            /** Owner Id */
            owner_id?: string | null;
            /**
             * Project Public
             * @default true
             */
            project_public: boolean;
            /**
             * Status
             * @default normal
             */
            status: string;
            /** Updated By */
            updated_by?: string | null;
            /** Created At */
            created_at?: string | null;
            /** Updated At */
            updated_at?: string | null;
            /**
             * Used By
             * @default 0
             */
            used_by: number;
        };
        /** UiModuleCreateIn */
        UiModuleCreateIn: {
            /** Project Id */
            project_id: string;
            /** Parent Id */
            parent_id?: string | null;
            /** Name */
            name: string;
            /**
             * Sort
             * @default 0
             */
            sort: number;
        };
        /** UiModuleNode */
        UiModuleNode: {
            /** Id */
            id: string;
            /** Parent Id */
            parent_id?: string | null;
            /** Name */
            name: string;
            /**
             * Sort
             * @default 0
             */
            sort: number;
            /**
             * Status
             * @default normal
             */
            status: string;
            /**
             * Count
             * @default 0
             */
            count: number;
            /**
             * Element Count
             * @default 0
             */
            element_count: number;
            /**
             * Case Count
             * @default 0
             */
            case_count: number;
            /**
             * Children
             * @default []
             */
            children: components["schemas"]["UiModuleNode"][];
        };
        /** UiModulePurgeOut */
        UiModulePurgeOut: {
            /**
             * Ok
             * @default true
             */
            ok: boolean;
            /**
             * Purged Modules
             * @default 0
             */
            purged_modules: number;
            /**
             * Detached Elements
             * @default 0
             */
            detached_elements: number;
            /**
             * Detached Cases
             * @default 0
             */
            detached_cases: number;
        };
        /** UserCreateIn */
        UserCreateIn: {
            /** Account */
            account: string;
            /** Name */
            name: string;
            /** Password */
            password: string;
            /** Email */
            email?: string | null;
            /**
             * Is System Admin
             * @default false
             */
            is_system_admin: boolean;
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
        /** api_case_delete_body */
        api_case_delete_body: {
            /** Project Id */
            project_id: string;
            /**
             * Force
             * @default false
             */
            force: boolean;
        };
        /** api_case_purge_body */
        api_case_purge_body: {
            /** Project Id */
            project_id: string;
            /** Confirm Name */
            confirm_name: string;
        };
        /** api_case_restore_body */
        api_case_restore_body: {
            /** Project Id */
            project_id: string;
        };
        /** api_case_update_body */
        api_case_update_body: {
            /** Project Id */
            project_id: string;
            /** Name */
            name?: string | null;
            /** Priority */
            priority?: string | null;
            request?: components["schemas"]["CaseOverlay"] | null;
            /** Assertions */
            assertions?: components["schemas"]["Assertion"][] | null;
            /**
             * Request Unset
             * @default []
             */
            request_unset: string[];
            /** Dataset Id */
            dataset_id?: string | null;
            /**
             * Dataset Set
             * @default false
             */
            dataset_set: boolean;
            /** Sort */
            sort?: number | null;
            /** Project Public */
            project_public?: boolean | null;
        };
        /** api_definition_delete_body */
        api_definition_delete_body: {
            /** Project Id */
            project_id: string;
        };
        /** api_definition_purge_body */
        api_definition_purge_body: {
            /** Project Id */
            project_id: string;
            /** Confirm Name */
            confirm_name: string;
        };
        /** api_definition_restore_body */
        api_definition_restore_body: {
            /** Project Id */
            project_id: string;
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
            /** Module Id */
            module_id?: string | null;
            /** Project Public */
            project_public?: boolean | null;
            /** Version */
            version: number;
        };
        /** api_module_delete_body */
        api_module_delete_body: {
            /** Project Id */
            project_id: string;
        };
        /** api_module_purge_body */
        api_module_purge_body: {
            /** Project Id */
            project_id: string;
            /** Confirm Name */
            confirm_name: string;
        };
        /** api_module_restore_body */
        api_module_restore_body: {
            /** Project Id */
            project_id: string;
        };
        /** api_module_update_body */
        api_module_update_body: {
            /** Project Id */
            project_id: string;
            /** Name */
            name?: string | null;
            /** Sort */
            sort?: number | null;
            /** Parent Id */
            parent_id?: string | null;
        };
        /** data_set_delete_body */
        data_set_delete_body: {
            /** Project Id */
            project_id: string;
        };
        /** data_set_update_body */
        data_set_update_body: {
            /** Project Id */
            project_id: string;
            /** Name */
            name?: string | null;
            /** Columns */
            columns?: string[] | null;
            /** Rows */
            rows?: string[][] | null;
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
        /** run_cancel_body */
        run_cancel_body: {
            /** Project Id */
            project_id: string;
        };
        /** run_rerun_step_body */
        run_rerun_step_body: {
            /** Project Id */
            project_id: string;
            /** Step Key */
            step_key: string;
            /** Row No */
            row_no?: number | null;
            /** Env Id */
            env_id?: string | null;
        };
        /** scenario_debug_body */
        scenario_debug_body: {
            /** Project Id */
            project_id: string;
            /** Graph */
            graph: {
                [key: string]: unknown;
            };
            /** Variables */
            variables?: {
                [key: string]: string;
            } | null;
            /** Env Id */
            env_id?: string | null;
            /** Fail Fast */
            fail_fast?: boolean | null;
        };
        /** scenario_delete_body */
        scenario_delete_body: {
            /** Project Id */
            project_id: string;
        };
        /** scenario_duplicate_body */
        scenario_duplicate_body: {
            /** Project Id */
            project_id: string;
            /** Name */
            name?: string | null;
            /** Module Id */
            module_id?: string | null;
        };
        /** scenario_module_delete_body */
        scenario_module_delete_body: {
            /** Project Id */
            project_id: string;
        };
        /** scenario_module_purge_body */
        scenario_module_purge_body: {
            /** Project Id */
            project_id: string;
            /** Confirm Name */
            confirm_name: string;
        };
        /** scenario_module_restore_body */
        scenario_module_restore_body: {
            /** Project Id */
            project_id: string;
        };
        /** scenario_module_update_body */
        scenario_module_update_body: {
            /** Project Id */
            project_id: string;
            /** Name */
            name?: string | null;
            /** Sort */
            sort?: number | null;
            /** Parent Id */
            parent_id?: string | null;
        };
        /** scenario_purge_body */
        scenario_purge_body: {
            /** Project Id */
            project_id: string;
            /** Confirm Name */
            confirm_name: string;
        };
        /** scenario_restore_body */
        scenario_restore_body: {
            /** Project Id */
            project_id: string;
        };
        /** scenario_run_body */
        scenario_run_body: {
            /** Project Id */
            project_id: string;
            /** Env Id */
            env_id?: string | null;
        };
        /** scenario_update_body */
        scenario_update_body: {
            /** Project Id */
            project_id: string;
            /** Version */
            version: number;
            /** Name */
            name?: string | null;
            /** Priority */
            priority?: string | null;
            /** Module Id */
            module_id?: string | null;
            /**
             * Module Set
             * @default false
             */
            module_set: boolean;
            /** Step Graph */
            step_graph?: {
                [key: string]: unknown;
            } | null;
            /** Variables */
            variables?: {
                [key: string]: string;
            } | null;
            /** Fail Fast */
            fail_fast?: boolean | null;
            /** Max Runtime Ms */
            max_runtime_ms?: number | null;
            /**
             * Max Runtime Set
             * @default false
             */
            max_runtime_set: boolean;
            /** Common Assertions */
            common_assertions?: {
                [key: string]: unknown;
            }[] | null;
            /**
             * Common Assertions Set
             * @default false
             */
            common_assertions_set: boolean;
            /** Env Id */
            env_id?: string | null;
            /**
             * Env Set
             * @default false
             */
            env_set: boolean;
            /** Project Public */
            project_public?: boolean | null;
        };
        /** ui_case_delete_body */
        ui_case_delete_body: {
            /** Project Id */
            project_id: string;
        };
        /** ui_case_purge_body */
        ui_case_purge_body: {
            /** Project Id */
            project_id: string;
            /** Confirm Name */
            confirm_name: string;
        };
        /** ui_case_restore_body */
        ui_case_restore_body: {
            /** Project Id */
            project_id: string;
        };
        /** ui_case_update_body */
        ui_case_update_body: {
            /** Project Id */
            project_id: string;
            /** Name */
            name?: string | null;
            /** Priority */
            priority?: string | null;
            /** Enabled */
            enabled?: boolean | null;
            /** Steps */
            steps?: {
                [key: string]: unknown;
            }[] | null;
            /**
             * Steps Set
             * @default false
             */
            steps_set: boolean;
            /** Module Id */
            module_id?: string | null;
            /**
             * Module Set
             * @default false
             */
            module_set: boolean;
            /** Env Id */
            env_id?: string | null;
            /**
             * Env Set
             * @default false
             */
            env_set: boolean;
            /** Project Public */
            project_public?: boolean | null;
        };
        /** ui_element_delete_body */
        ui_element_delete_body: {
            /** Project Id */
            project_id: string;
        };
        /** ui_element_purge_body */
        ui_element_purge_body: {
            /** Project Id */
            project_id: string;
            /** Confirm Name */
            confirm_name: string;
        };
        /** ui_element_restore_body */
        ui_element_restore_body: {
            /** Project Id */
            project_id: string;
        };
        /** ui_element_update_body */
        ui_element_update_body: {
            /** Project Id */
            project_id: string;
            /** Name */
            name?: string | null;
            /** Locator Type */
            locator_type?: string | null;
            /** Locator */
            locator?: string | null;
            /** Comment */
            comment?: string | null;
            /** Module Id */
            module_id?: string | null;
            /**
             * Module Set
             * @default false
             */
            module_set: boolean;
            /** Project Public */
            project_public?: boolean | null;
        };
        /** ui_module_delete_body */
        ui_module_delete_body: {
            /** Project Id */
            project_id: string;
        };
        /** ui_module_purge_body */
        ui_module_purge_body: {
            /** Project Id */
            project_id: string;
            /** Confirm Name */
            confirm_name: string;
        };
        /** ui_module_restore_body */
        ui_module_restore_body: {
            /** Project Id */
            project_id: string;
        };
        /** ui_module_update_body */
        ui_module_update_body: {
            /** Project Id */
            project_id: string;
            /** Name */
            name?: string | null;
            /** Sort */
            sort?: number | null;
            /** Parent Id */
            parent_id?: string | null;
        };
        /** user_status_body */
        user_status_body: {
            /** Status */
            status: string;
        };
        /** user_update_body */
        user_update_body: {
            /** Name */
            name?: string | null;
            /** Email */
            email?: string | null;
            /** Password */
            password?: string | null;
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
    list_agent_tools_api_v1_agent_tools_get: {
        parameters: {
            query: {
                project_id: string;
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
    run_events_api_v1_events_run__run_id__get: {
        parameters: {
            query: {
                project_id: string;
                cursor?: number | null;
            };
            header?: never;
            path: {
                run_id: string;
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
    get_api_case_list_api_v1_api_cases_get: {
        parameters: {
            query: {
                project_id: string;
                definition_id?: string | null;
                recycled?: boolean;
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
    post_api_case_create_api_v1_api_cases_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["CaseCreateIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CaseOut"];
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
    get_api_case_get_api_v1_api_cases__case_id__get: {
        parameters: {
            query: {
                project_id: string;
            };
            header?: never;
            path: {
                case_id: string;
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
                    "application/json": components["schemas"]["CaseOut"];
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
    patch_api_case_update_api_v1_api_cases__case_id__patch: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                case_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["api_case_update_body"] | null;
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CaseOut"];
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
    post_api_case_delete_api_v1_api_cases__case_id__delete_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                case_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["api_case_delete_body"] | null;
            };
        };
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
    post_api_case_restore_api_v1_api_cases__case_id__restore_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                case_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["api_case_restore_body"] | null;
            };
        };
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
    post_api_case_purge_api_v1_api_cases__case_id__purge_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                case_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["api_case_purge_body"] | null;
            };
        };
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
    get_data_set_list_api_v1_datasets_get: {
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
    post_data_set_create_api_v1_datasets_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["DatasetCreateIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["DatasetOut"];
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
    patch_data_set_update_api_v1_datasets__dataset_id__patch: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                dataset_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["data_set_update_body"] | null;
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["DatasetOut"];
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
    post_data_set_delete_api_v1_datasets__dataset_id__delete_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                dataset_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["data_set_delete_body"] | null;
            };
        };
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
    get_api_module_tree_api_v1_api_modules_get: {
        parameters: {
            query: {
                project_id: string;
                include_recycled?: boolean;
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
    post_api_module_create_api_v1_api_modules_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ModuleCreateIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ModuleNode"];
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
    patch_api_module_update_api_v1_api_modules__module_id__patch: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                module_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["api_module_update_body"] | null;
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ModuleNode"];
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
    post_api_module_delete_api_v1_api_modules__module_id__delete_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                module_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["api_module_delete_body"] | null;
            };
        };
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
    post_api_module_purge_api_v1_api_modules__module_id__purge_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                module_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["api_module_purge_body"] | null;
            };
        };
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
    post_api_module_restore_api_v1_api_modules__module_id__restore_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                module_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["api_module_restore_body"] | null;
            };
        };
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
    get_run_record_list_api_v1_runs_get: {
        parameters: {
            query: {
                project_id: string;
                subject_id?: string | null;
                trigger?: string | null;
                status?: string | null;
                subject_type?: string | null;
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
    get_run_get_api_v1_runs__run_id__get: {
        parameters: {
            query: {
                project_id: string;
            };
            header?: never;
            path: {
                run_id: string;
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
                recycled?: boolean;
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
    post_api_definition_delete_api_v1_api_definitions__definition_id__delete_post: {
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
                "application/json": components["schemas"]["api_definition_delete_body"] | null;
            };
        };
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
    post_api_definition_purge_api_v1_api_definitions__definition_id__purge_post: {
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
                "application/json": components["schemas"]["api_definition_purge_body"] | null;
            };
        };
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
    post_api_definition_restore_api_v1_api_definitions__definition_id__restore_post: {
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
                "application/json": components["schemas"]["api_definition_restore_body"] | null;
            };
        };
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
    post_api_debug_api_v1_api_debug_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ApiDebugIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["DebugOut"];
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
    get_audit_list_api_v1_audit_get: {
        parameters: {
            query?: {
                project_id?: string | null;
                entry?: string | null;
                action?: string | null;
                user_id?: string | null;
                ok?: boolean | null;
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
    get_global_config_get_api_v1_envs_global_config_get: {
        parameters: {
            query: {
                project_id: string;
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
    post_global_config_update_api_v1_envs_global_config_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["GlobalConfigUpdateIn"];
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
    get_artifact_download_api_v1_artifacts__run_id___name__get: {
        parameters: {
            query: {
                project_id: string;
            };
            header?: never;
            path: {
                run_id: string;
                name: string;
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
    get_report_list_api_v1_reports_get: {
        parameters: {
            query: {
                project_id: string;
                subject_id?: string | null;
                trigger?: string | null;
                status?: string | null;
                subject_type?: string | null;
                env_id?: string | null;
                created_by?: string | null;
                since?: string | null;
                until?: string | null;
                include_debug?: boolean;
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
    get_report_get_api_v1_reports__run_id__get: {
        parameters: {
            query: {
                project_id: string;
            };
            header?: never;
            path: {
                run_id: string;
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
    get_report_step_detail_api_v1_reports__run_id__steps_get: {
        parameters: {
            query: {
                project_id: string;
                step_key: string;
                row_no?: number;
            };
            header?: never;
            path: {
                run_id: string;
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
    get_project_member_candidates_api_v1_project_member_candidates_get: {
        parameters: {
            query: {
                project_id: string;
                q?: string;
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
    get_user_list_api_v1_system_users_get: {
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
    post_user_create_api_v1_system_users_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["UserCreateIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["UserOut"];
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
    patch_user_update_api_v1_system_users__user_id__patch: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                user_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["user_update_body"] | null;
            };
        };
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
    post_user_status_api_v1_system_users__user_id__status_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                user_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["user_status_body"] | null;
            };
        };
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
    post_password_change_self_api_v1_auth_password_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["PasswordChangeIn"];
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
    get_role_template_list_api_v1_role_templates_get: {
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
                    "application/json": unknown;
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
    get_scenario_module_tree_api_v1_scenario_modules_get: {
        parameters: {
            query: {
                project_id: string;
                include_recycled?: boolean;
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
    post_scenario_module_create_api_v1_scenario_modules_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ScenarioModuleCreateIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ScenarioModuleNode"];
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
    patch_scenario_module_update_api_v1_scenario_modules__module_id__patch: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                module_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["scenario_module_update_body"] | null;
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ScenarioModuleNode"];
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
    post_scenario_module_delete_api_v1_scenario_modules__module_id__delete_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                module_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["scenario_module_delete_body"] | null;
            };
        };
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
    post_scenario_module_restore_api_v1_scenario_modules__module_id__restore_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                module_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["scenario_module_restore_body"] | null;
            };
        };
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
    post_scenario_module_purge_api_v1_scenario_modules__module_id__purge_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                module_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["scenario_module_purge_body"] | null;
            };
        };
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
    get_scenario_list_api_v1_scenarios_get: {
        parameters: {
            query: {
                project_id: string;
                module_id?: string | null;
                recycled?: boolean;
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
    post_scenario_create_api_v1_scenarios_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ScenarioCreateIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ScenarioOut"];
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
    get_scenario_get_api_v1_scenarios__scenario_id__get: {
        parameters: {
            query: {
                project_id: string;
            };
            header?: never;
            path: {
                scenario_id: string;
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
                    "application/json": components["schemas"]["ScenarioOut"];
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
    patch_scenario_update_api_v1_scenarios__scenario_id__patch: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                scenario_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["scenario_update_body"] | null;
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ScenarioOut"];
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
    post_scenario_delete_api_v1_scenarios__scenario_id__delete_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                scenario_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["scenario_delete_body"] | null;
            };
        };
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
    post_scenario_restore_api_v1_scenarios__scenario_id__restore_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                scenario_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["scenario_restore_body"] | null;
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ScenarioOut"];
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
    post_scenario_purge_api_v1_scenarios__scenario_id__purge_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                scenario_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["scenario_purge_body"] | null;
            };
        };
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
    post_scenario_duplicate_api_v1_scenarios__scenario_id__duplicate_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                scenario_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["scenario_duplicate_body"] | null;
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ScenarioOut"];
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
    post_scenario_batch_move_api_v1_scenario_batch_move_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ScenarioBatchMoveIn"];
            };
        };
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
    get_scenario_references_api_v1_scenario_references_get: {
        parameters: {
            query: {
                project_id: string;
                case_id?: string | null;
                definition_id?: string | null;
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
                    "application/json": components["schemas"]["ScenarioReferencesOut"];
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
    post_scenario_run_api_v1_scenarios__scenario_id__run_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                scenario_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["scenario_run_body"] | null;
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RunEnqueueOut"];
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
    post_scenario_debug_api_v1_scenarios__scenario_id__debug_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                scenario_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["scenario_debug_body"] | null;
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RunEnqueueOut"];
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
    post_run_cancel_api_v1_runs__run_id__cancel_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                run_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["run_cancel_body"] | null;
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RunCancelOut"];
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
    post_run_rerun_step_api_v1_runs__run_id__rerun_step_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                run_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["run_rerun_step_body"] | null;
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RerunStepOut"];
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
    get_search_assets_api_v1_search_assets_get: {
        parameters: {
            query: {
                project_id: string;
                q: string;
                kind?: string | null;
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
                    "application/json": components["schemas"]["SearchAssetsOut"];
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
    get_ui_module_tree_api_v1_ui_modules_get: {
        parameters: {
            query: {
                project_id: string;
                include_recycled?: boolean;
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
    post_ui_module_create_api_v1_ui_modules_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["UiModuleCreateIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["UiModuleNode"];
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
    patch_ui_module_update_api_v1_ui_modules__module_id__patch: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                module_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["ui_module_update_body"] | null;
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["UiModuleNode"];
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
    post_ui_module_delete_api_v1_ui_modules__module_id__delete_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                module_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["ui_module_delete_body"] | null;
            };
        };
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
    post_ui_module_restore_api_v1_ui_modules__module_id__restore_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                module_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["ui_module_restore_body"] | null;
            };
        };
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
    post_ui_module_purge_api_v1_ui_modules__module_id__purge_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                module_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["ui_module_purge_body"] | null;
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["UiModulePurgeOut"];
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
    get_ui_case_list_api_v1_ui_cases_get: {
        parameters: {
            query: {
                project_id: string;
                module_id?: string | null;
                unfiled_only?: boolean;
                recycled?: boolean;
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
    post_ui_case_create_api_v1_ui_cases_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["UiCaseCreateIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["UiCaseOut"];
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
    get_ui_case_get_api_v1_ui_cases__case_id__get: {
        parameters: {
            query: {
                project_id: string;
            };
            header?: never;
            path: {
                case_id: string;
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
                    "application/json": components["schemas"]["UiCaseOut"];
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
    patch_ui_case_update_api_v1_ui_cases__case_id__patch: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                case_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["ui_case_update_body"] | null;
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["UiCaseOut"];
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
    post_ui_case_delete_api_v1_ui_cases__case_id__delete_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                case_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["ui_case_delete_body"] | null;
            };
        };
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
    post_ui_case_restore_api_v1_ui_cases__case_id__restore_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                case_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["ui_case_restore_body"] | null;
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["UiCaseOut"];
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
    post_ui_case_purge_api_v1_ui_cases__case_id__purge_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                case_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["ui_case_purge_body"] | null;
            };
        };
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
    get_ui_case_references_api_v1_ui_case_references_get: {
        parameters: {
            query: {
                project_id: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": string[];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["UiCaseReferencesOut"];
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
    get_ui_element_list_api_v1_ui_elements_get: {
        parameters: {
            query: {
                project_id: string;
                module_id?: string | null;
                unfiled_only?: boolean;
                recycled?: boolean;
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
    post_ui_element_create_api_v1_ui_elements_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["UiElementCreateIn"];
            };
        };
        responses: {
            /** @description Successful Response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["UiElementOut"];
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
    get_ui_element_get_api_v1_ui_elements__element_id__get: {
        parameters: {
            query: {
                project_id: string;
            };
            header?: never;
            path: {
                element_id: string;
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
                    "application/json": components["schemas"]["UiElementOut"];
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
    patch_ui_element_update_api_v1_ui_elements__element_id__patch: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                element_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["ui_element_update_body"] | null;
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["UiElementOut"];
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
    post_ui_element_delete_api_v1_ui_elements__element_id__delete_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                element_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["ui_element_delete_body"] | null;
            };
        };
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
    post_ui_element_restore_api_v1_ui_elements__element_id__restore_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                element_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["ui_element_restore_body"] | null;
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["UiElementOut"];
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
    post_ui_element_purge_api_v1_ui_elements__element_id__purge_post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                element_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["ui_element_purge_body"] | null;
            };
        };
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
