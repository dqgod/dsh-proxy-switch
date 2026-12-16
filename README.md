# DSH Proxy Switch

DeepSeek Harness 0.3 的网络代理插件。可以跟随 Windows 系统代理，也可以为 Harness 单独指定 HTTP(S) 代理，并按模型提供商分流。

**适配范围** 为 Desktop 0.3.0 和 Web。已使用 Desktop 0.3.0 随附的核心 `0.3.0-rc.3` 在隔离 Web profile 中测试。其他版本请先验证。

## 安装

1. 在「插件」里停用其他管理全局代理的插件，例如 `@copylee/dsh-proxy` 和 `@yanglaofish/dsh-proxy-pro`。多个插件同时接管同一进程的网络设置可能互相覆盖。
2. 选择「插件 → 添加插件」，在自定义安装源输入以下内容，然后安装并选择「立即启用」。

   ```text
   github:dqgod/dsh-proxy-switch
   ```

3. 如提示重启，完全退出 Harness 后重新打开。进入「设置 → 网络代理」，配置后打开开关，点击「保存并应用」。

Web 用户也可运行以下命令，然后重新启动 Web 实例。

```sh
dsh plugin --profile web add github:dqgod/dsh-proxy-switch
```

GitHub 访问受限时，可在本地解压仓库，将含 `package.json` 的目录绝对路径填入「添加插件」。插件无需构建，运行时使用宿主的网络模块。

## 怎么用

| 功能 | 行为 |
| --- | --- |
| Windows 系统代理 | 读取当前用户的手动代理，每 30 秒检查一次。支持 HTTP、HTTPS 分别指定服务器。系统代理关闭时恢复宿主原有策略，待系统代理开启后自动接管。 |
| 自定义地址 | 例如 `127.0.0.1:7890` 或 `https://proxy.example:8443`，可用于 Windows 以外的平台。 |
| 直连名单 | 例如 `example.org, internal.test:8443`。域名包含子域名。回环地址始终直连。系统模式会合并可识别的 Windows 例外条目。 |
| 模型提供商分流 | 添加提供商 ID，选择直连或指定独立代理。独立代理也遵守直连名单。未匹配的提供商走全局策略。 |
| 会话顶部开关 | 立即修改当前 profile 的总开关，影响同一宿主的所有会话。开关显示启用偏好，实际路由可在设置页查看。 |
| 检查全局路由 | 使用宿主的 `proxyRouteFor` 判断指定网址走代理还是直连。仅将协议、主机和端口交给本机或自托管的 Harness，不访问目标站点。 |

例如，想让网页请求走本机代理，DeepSeek 账号的模型流请求直连，可选「自定义地址」，填写本机 HTTP 代理端口，再添加 `deepseek-account` 的「直连」规则。保存后用「检查全局路由」核对普通网址，模型分流规则只作用于模型流。

### 作用范围

- 默认关闭。仅当全局代理生效时应用提供商规则。关闭或停用插件会恢复宿主此前的网络设置，启动时已有代理的环境可能仍走代理。
- 全局策略使用宿主的 `dsh-http-proxy`，覆盖使用默认 Undici 调度器的请求及读取该代理策略的工具。子进程遵循宿主的环境继承规则，已启动的外部进程不会被重新配置。
- 提供商规则作用于 `llm/stream` 中使用默认调度器的请求。模型列表获取、独立网络客户端和显式指定其他调度器的适配器不受此分流控制。
- 仅支持 HTTP(S) 代理。暂不解析 PAC、SOCKS、CIDR、`<local>` 和 `10.*` 等 Windows 特有模式。系统列表中无法转换的条目会显示数量，请按需补充域名或具体 IP。
- 配置按 profile 保存。请勿填写代理用户名、密码或令牌。插件不修改操作系统代理，不迁移其他插件的配置。

## 实现与验证

设置页与会话开关共用 Harness 0.3 的 `configForms`。页面保存时通过 `mutate` 原子提交字段，并用修订号防止覆盖其他窗口的更新。只读状态接口通过 `connection.fetch.register` 注册，由宿主校验登录和所有者权限。配置读取独立于状态接口。

```sh
npm test
# 使用与 Harness 匹配的 Node，传入对应的 CLI JS 入口路径
node test/network.mjs /path/to/@deepseek-ai/dsh/lib/bin.js
node test/harness.mjs /path/to/@deepseek-ai/dsh/lib/bin.js
# 可选，使用 GitHub 主分支做一次全新安装，需要 Git 和 pnpm
node test/harness.mjs /path/to/@deepseek-ai/dsh/lib/bin.js --from-github
# 可选，React 交互测试
npm install --no-save --package-lock=false --ignore-scripts react@19.2.3 react-test-renderer@19.2.3
node test/client.mjs
```

单元测试需要 Node 22 或更新版本。网络测试使用两个本地模拟代理。宿主测试创建临时 `DSH_HOME`，在回环地址启动 Web 实例，验证客户端加载、认证、配置读写、热更新和重启恢复，结束后删除临时 profile。

## 参考与许可

设计参考了 [copylee711/dsh-proxy](https://github.com/copylee711/dsh-proxy) 的提供商分流与 [yanglaofish/dsh-proxy-pro](https://github.com/yanglaofish/dsh-proxy-pro) 的系统代理、会话开关及路由检查。感谢两个项目的作者。

[MIT License](LICENSE)
