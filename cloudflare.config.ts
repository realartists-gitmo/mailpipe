import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "mailpipe",
		compatibilityDate: "2026-02-07",
		compatibilityFlags: [
			"nodejs_compat",
		],
		entrypoint: "src/index.ts",
		observability: {
			enabled: false,
			headSamplingRate: 1,
			logs: {
				enabled: true,
				headSamplingRate: 1,
				persist: true,
				invocationLogs: true,
			},
			traces: {
				enabled: false,
				persist: true,
				headSamplingRate: 1,
			},
		},
		env: {
			EMAIL_KV: bindings.kv({
				id: "f0acefa95dfc4640ac499f9df4572ceb",
			}),
			DISCORD_BOT_TOKEN: bindings.secret(),
			DISCORD_APP_ID: bindings.secret(),
			DISCORD_PUBLIC_KEY: bindings.secret(),
		},
	},
});
