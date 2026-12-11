// Apps (M6, agents#30): the services an agent can work with, as a gallery with their official logos. An app is
// «connected» when its owner has an access that reaches it (an API key for its domains, an MCP server on its host,
// a site login on its origin); for an agent's gallery, when that access is granted to the agent.
// Logos: bundled from simple-icons (CC0, server/logos/LICENSE.md); brands simple-icons does not carry fall back
// to the favicon of their site, then to a generic icon (server/src/favicon.ts).

export type AppKind = 'mcp' | 'key' | 'site' | 'cli' | 'internal';
export type AppCategory = { slug: string; name: string };

export type AppEntry = {
	slug: string;
	name: string;
	category: string;
	/** Same-origin URL of its logo (bundled SVG, or the favicon resolver); always renders something. */
	logoUrl: string;
	/** How it connects: the suggested way for a catalog app, the access' own kind for a custom one. */
	kind: AppKind;
	connected: boolean;
	/** The owner's access that reaches it (granted or not to the agent), to grant or edit it. */
	accessId?: number;
	/** Hints to set it up (catalog apps): the key's usual variable and domains, or its official MCP URL. */
	keyName?: string;
	domains?: string[];
	mcpUrl?: string;
	/** Not in the catalog: one of the owner's own accesses. */
	custom?: boolean;
};

/** GET /api/apps and GET /api/agents/:id/apps (an agent's: the MCP servers it holds an OAuth sign-in for). */
export type AppsResponse = {
	categories: AppCategory[];
	apps: AppEntry[];
	signedIn?: string[];
	/** The owner may define internal services and grant them (an admin's «dev» flag). */
	dev?: boolean;
};

export const APP_CATEGORIES: AppCategory[] = [
	{ slug: 'desarrollo', name: 'Desarrollo' },
	{ slug: 'productividad', name: 'Productividad' },
	{ slug: 'google', name: 'Google' },
	{ slug: 'comunicacion', name: 'Comunicación' },
	{ slug: 'ventas', name: 'Ventas y pagos' },
	{ slug: 'automatizacion', name: 'Automatización' },
	{ slug: 'internos', name: 'Servicios internos' },
	{ slug: 'otras', name: 'Tus apps' },
];

/**
 * The catalog. `domains`: hosts that identify it (an access on one of them connects it; *.x for subdomains).
 * `logo`: bundled SVG (server/logos/<slug>.svg); without it, the favicon of `site`.
 */
export type CatalogApp = {
	slug: string;
	name: string;
	category: string;
	kind: AppKind;
	domains: string[];
	site: string;
	logo: boolean;
	keyName?: string;
	mcpUrl?: string;
};
const app = (
	slug: string,
	name: string,
	category: string,
	kind: AppKind,
	domains: string[],
	extra: Partial<CatalogApp> = {},
): CatalogApp => ({ slug, name, category, kind, domains, site: `https://${domains[0]}`, logo: true, ...extra });

export const APP_CATALOG: CatalogApp[] = [
	// The access suggestions of Configuración → Accesos (web/src/Access.tsx), with their variables and domains.
	app('github', 'GitHub', 'desarrollo', 'key', ['github.com', 'api.github.com', 'uploads.github.com'], {
		keyName: 'GITHUB_TOKEN',
		// Verified 2026-12-09: https://github.com/github/github-mcp-server/blob/main/docs/remote-server.md
		mcpUrl: 'https://api.githubcopilot.com/mcp/',
	}),
	app('gitlab', 'GitLab', 'desarrollo', 'key', ['gitlab.com'], { keyName: 'GITLAB_TOKEN' }),
	app('openai', 'OpenAI', 'desarrollo', 'key', ['openai.com', 'api.openai.com'], {
		keyName: 'OPENAI_KEY',
		logo: false,
	}),
	app('stripe', 'Stripe', 'ventas', 'key', ['stripe.com', 'api.stripe.com'], {
		keyName: 'STRIPE_API_KEY',
		// Verified 2026-12-09: https://docs.stripe.com/mcp (URL in https://docs.stripe.com/treasury/agents)
		mcpUrl: 'https://mcp.stripe.com',
	}),
	app('linear', 'Linear', 'productividad', 'mcp', ['linear.app', 'api.linear.app', 'mcp.linear.app'], {
		keyName: 'LINEAR_API_KEY',
		// Verified 2026-12-09: https://linear.app/docs/mcp
		mcpUrl: 'https://mcp.linear.app/mcp',
	}),
	app('notion', 'Notion', 'productividad', 'mcp', ['notion.so', 'api.notion.com', 'mcp.notion.com'], {
		keyName: 'NOTION_TOKEN',
		// Verified 2026-12-09: https://developers.notion.com/guides/mcp/get-started-with-mcp
		mcpUrl: 'https://mcp.notion.com/mcp',
	}),
	app('slack', 'Slack', 'comunicacion', 'key', ['slack.com'], { keyName: 'SLACK_BOT_TOKEN', logo: false }),
	// Common services the agent reaches with its browser (a site login) or an API key.
	app('sentry', 'Sentry', 'desarrollo', 'mcp', ['sentry.io', 'mcp.sentry.dev'], {
		// Verified 2026-12-09: https://github.com/getsentry/sentry-docs/blob/master/docs/product/snapshots/agentic-workflow/index.mdx
		mcpUrl: 'https://mcp.sentry.dev/mcp',
	}),
	app('supabase', 'Supabase', 'desarrollo', 'mcp', ['supabase.com', 'mcp.supabase.com'], {
		// Verified 2026-12-09: https://supabase.com/docs/guides/ai-tools/mcp
		mcpUrl: 'https://mcp.supabase.com/mcp',
	}),
	app('vercel', 'Vercel', 'desarrollo', 'site', ['vercel.com']),
	app('cloudflare', 'Cloudflare', 'desarrollo', 'site', ['dash.cloudflare.com', 'api.cloudflare.com']),
	app('jira', 'Jira', 'productividad', 'site', ['*.atlassian.net', 'atlassian.com']),
	app('confluence', 'Confluence', 'productividad', 'site', ['*.atlassian.net', 'atlassian.com']),
	app('asana', 'Asana', 'productividad', 'site', ['app.asana.com']),
	app('trello', 'Trello', 'productividad', 'site', ['trello.com']),
	app('clickup', 'ClickUp', 'productividad', 'site', ['app.clickup.com']),
	app('airtable', 'Airtable', 'productividad', 'site', ['airtable.com']),
	app('figma', 'Figma', 'productividad', 'site', ['figma.com']),
	app('gmail', 'Gmail', 'google', 'site', ['mail.google.com']),
	app('googlecalendar', 'Google Calendar', 'google', 'site', ['calendar.google.com']),
	app('googledrive', 'Google Drive', 'google', 'site', ['drive.google.com']),
	app('googledocs', 'Google Docs', 'google', 'site', ['docs.google.com']),
	app('googlesheets', 'Google Sheets', 'google', 'site', ['sheets.google.com', 'docs.google.com']),
	app('discord', 'Discord', 'comunicacion', 'site', ['discord.com']),
	app('telegram', 'Telegram', 'comunicacion', 'site', ['web.telegram.org']),
	app('zoom', 'Zoom', 'comunicacion', 'site', ['zoom.us']),
	app('intercom', 'Intercom', 'comunicacion', 'site', ['app.intercom.com']),
	app('zendesk', 'Zendesk', 'comunicacion', 'site', ['*.zendesk.com']),
	app('mailchimp', 'Mailchimp', 'comunicacion', 'site', ['mailchimp.com', '*.admin.mailchimp.com']),
	app('mercadopago', 'Mercado Pago', 'ventas', 'site', ['mercadopago.com.mx', 'api.mercadopago.com']),
	app('shopify', 'Shopify', 'ventas', 'site', ['*.myshopify.com', 'admin.shopify.com']),
	app('hubspot', 'HubSpot', 'ventas', 'site', ['app.hubspot.com', 'api.hubapi.com']),
	app('calendly', 'Calendly', 'ventas', 'site', ['calendly.com']),
	app('zapier', 'Zapier', 'automatizacion', 'site', ['zapier.com']),
	app('make', 'Make', 'automatizacion', 'site', ['make.com', '*.make.com']),
	app('n8n', 'n8n', 'automatizacion', 'site', ['n8n.io', '*.app.n8n.cloud']),
];
