# Hello example

[中文](https://github.com/AI-for-anyone/loop-now/blob/main/plugins/official/hello/README.zh-CN.md)

The smallest official plugin. It ships with Loop Now to show what a plugin's platform side does and to check that plugins work on your installation: whenever an Agent's reply ends in a project where the plugin is enabled, it writes one line to the plugin's log, starting with a greeting you can configure.

It needs no permissions, accounts or outside services, and does nothing beyond this. Install it to try plugins out, and uninstall it when you are done.

## 1. Install

In the console, open **Plugin market**. Under **Official plugins that ship with the platform**, click **Install** on **Hello example**, check the preview, and confirm. Or with the CLI:

```sh
loopctl plugin install hello
```

## 2. Configure (optional)

The plugin has one setting, on its **Config** tab (**Plugin market** › **Hello example** › **Details** › **Config**). The form labels come from the plugin's manifest, in English or Chinese to match the console.

| Field | Label in the form | Default | What it does |
|---|---|---|---|
| `greeting` | Greeting | `Hello` | The word each log line starts with. Can be overridden per project. |

To use a different greeting in one project, set it on that project's plugin page under **This project's config**. A changed greeting is used from the next log line on.

## 3. Enable it in a project

**Project settings** › **Plugins** › **Manage project plugins**: enable **Hello example**.

## Use it

When any reply in the project ends, open **Plugin market** › **Hello example** › **Details** › **Logs**. You will see a line like `Hello! Agent <Agent id> finished a run: completed, 1234 tokens`, with your greeting in place of `Hello`. The status is `completed`, `failed` or `interrupted`. The **Events** tab lists each `run.ended` event the plugin received.

## Troubleshooting

- **No log lines:** the plugin must be enabled in the Agent's project; events from other projects do not reach it. The **Plugin market** page also shows the state of the plugin host, which runs plugins' platform sides. If it says the server has no plugin host, the server was started without `LOOP_NOW_PLUGIN_HOST_ENTRY`, and nothing is logged.
- **No official plugins to install:** the server was started without `LOOP_NOW_PLUGIN_OFFICIAL_DIR`.
- Logs are kept for 7 days. Uninstalling the plugin deletes its config and project enablement.

## Writing your own plugin

This plugin's [source](https://github.com/AI-for-anyone/loop-now/tree/main/plugins/official/hello) is the smallest starting point. The rules are in the [plugin specification](https://github.com/AI-for-anyone/loop-now/blob/main/plugins/SPEC.md) and the [SDK reference](https://github.com/AI-for-anyone/loop-now/blob/main/plugins/sdk/README.md).
