# Logos

The `<slug>.svg` files here (except `generic.svg`) are copied unchanged from
[simple-icons](https://github.com/simple-icons/simple-icons) **16.38.1** (npm `simple-icons@16.38.1`), whose icon
data is released under **CC0 1.0 Universal**. The only change: each `<svg>` gets `fill="#<hex>"`, the brand color
from that release's `data/simple-icons.json`.

The marks themselves are trademarks of their owners. Following simple-icons' DISCLAIMER, they are used here only to
identify each service in the Apps gallery, not to imply endorsement. Brands simple-icons does not carry (OpenAI,
Slack) are not bundled: their logo is their own site's favicon (server/src/favicon.ts).

`whatsapp.svg` (same release and treatment) is bundled for the WhatsApp channel; it is not a catalog app.

The technology logos of internal services (076: `postgresql`, `mysql`, `mariadb`, `mongodb`, `redis`, `mqtt`,
`rabbitmq`, `minio`, `synology`, `grafana`, `homeassistant`, `nodered`, `influxdb`, `elasticsearch`, `nginx`) are
bundled the same way (same release and treatment), shown on a service's tile once its connection test recognizes the
technology. simple-icons carries no OpenSSH or Amazon S3 mark: those show `generic.svg`.

`generic.svg` is Agents' own (no third-party mark). simple-icons has no generic web/globe icon; `generic.svg` is the fallback.

To add one: take `icons/<slug>.svg` from the same simple-icons release, add its `fill`, and list it in
`shared/apps.ts`.
