# Despliegue de Agents

`just deploy` (desde `wip`) publica **y despliega**, todo a mano desde la Mac; nada en Komodo escucha pushes ni webhooks, y no hace falta `just dev` arriba. Es interactivo ([@clack/prompts](https://github.com/bombshell-dev/clack)): pregunta la versión de cada artefacto que cambió y no toca producción hasta que escribes `prod`. El código: [`scripts/release/deploy.ts`](../scripts/release/deploy.ts) y [`versions.ts`](../scripts/release/versions.ts).

- `just deploy plan`: lo que cambió desde la última versión de cada artefacto, la versión sugerida, las migraciones nuevas y el diff del compose del stack. Sólo lee.
- `just deploy volver`: elige, por artefacto, a qué versión publicada vuelve; verifica sus firmas, mueve `:beta` y despliega el compose del commit de esa app. **No deshace migraciones.**

## Artefactos y versiones

Cada imagen tiene su propia versión semver, en un tag anotado de git que guarda su digest y el commit del que salió:

| Artefacto   | Imagen           | Lo que entra (cambia → pide versión)                                                                                       | Tags             |
| ----------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| App         | `agents-app`     | `Dockerfile`, `.dockerignore`, `package.json`, `bun.lock`, `server/`, `web/`, `shared/`, `whatsapp/`, `sandbox/harness.ts` | `app/vX.Y.Z`     |
| Computadora | `agents-sandbox` | `sandbox/`                                                                                                                 | `sandbox/vX.Y.Z` |
| Proxy       | `agents-proxy`   | `proxy/`                                                                                                                   | `proxy/vX.Y.Z`   |

- Las pruebas (`*.test.ts`, `*_test.py`, `web/tests`) no cuentan como cambio.
- La sugerida sale de los commits convencionales de esas rutas: en 0.x, lo que rompe (`feat!:` o `BREAKING CHANGE`) sube la menor y todo lo demás el parche; desde 1.0, semver estricto. Se puede elegir otra (`patch`, `minor`, `major` u «Otra») o **no publicar**: esa imagen se queda en su `:beta` y las pruebas corren contra ella.
- Hasta `v0.0.10-beta` las tres compartían un tag `vX.Y.Z-beta`; un artefacto sin tag propio **hereda** el último (`0.0.10`, su commit y la imagen `:<sha12>`).
- La versión va en la etiqueta `org.opencontainers.image.version` de su imagen («Computadora → Versiones» la muestra) y, en la app, en `/healthz` (`version` y `sha`). En Zot cada imagen queda con `:<sha12>`, `:<versión>` y `:beta`.

## Flujo

```text
Mac     wip limpio y no detrás de origin/wip · API key de Komodo (1Password)
Mac     por artefacto: ¿cambió desde su versión? → elegir versión (o no publicar)
Mac     resumen: versiones, compose (diff), migraciones nuevas · escribir «prod»
Mac     just sanitize history · format check · lint · check            (rápido, sin base de datos)
reko-5  git archive <sha> | buildx build --push                        sólo lo elegido, :<sha12>
reko-5  scripts/ci/e2e.sh contra las imágenes que quedarían            lo nuevo, o el :beta de lo que no cambia;
        PostgreSQL desechable, la app real arranca y /healthz, pruebas del servidor con base, E2E del asistente y de compartir
Mac     git push wip
Komodo  stack de un solo uso agents-firma: cosign sign -a git_sha=<sha> de lo nuevo; se destruye
reko-5  cosign verify contra release/cosign.pub (llave, digest y git_sha) · :beta y :<versión> → ese digest
Komodo  deploy/agents.compose.yaml del commit → stack agents (sólo el compose; el Environment no se toca) · Deploy
Mac     espera a que https://agents.cubytest.space/healthz diga ready (y el sha, si la app es nueva)
Mac     tags anotados <artefacto>/vX.Y.Z (digest, commit y lo que trae) → origin
```

Si algo falla se detiene ahí: antes de la firma no hay nada publicado (sólo imágenes `:<sha12>` sin firma en Zot, que nadie usa); después, el mensaje dice en qué paso quedó. Hasta los tags, un despliegue que falla no gasta números de versión. Las migraciones corren al arrancar la app y ninguna se deshace al volver atrás.

El CI de GitHub (`.github/workflows/checks.yml`) sigue igual para PRs y pushes a `main`, pero el despliegue no depende de él.

## Runners de CI (reko-3)

Los tres jobs piden `runs-on: [self-hosted, linux, x64, agents]`. Los runners de GitHub no arrancan mientras la cuenta tenga un bloqueo de facturación («your account is locked due to a billing issue»), aunque el repo sea público. Se administran con Runner Fleet (`~/dev/work/runners`, un runner por contenedor). Lo que necesita un runner de este repo:

| Qué                                                                                                                                               | Por qué                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Registrado en `AngelMaldonado/agents`, con el label `agents`                                                                                      | Así lo eligen los jobs; ningún otro repo debe usarlo.                                                                                                                                                                                                             |
| `linux/amd64`                                                                                                                                     | El E2E construye imágenes `--platform linux/amd64` y `just` se descarga para x86_64.                                                                                                                                                                              |
| Docker: el Docker in Docker de Runner Fleet (por omisión, `DOCKER_HOST=tcp://runner-dind:2375`) o el del host (`job_docker_backend: host-socket`) | `scripts/ci/postgres.sh` deja la base donde el job la alcanza (en el DinD, en un puerto libre: lo comparten los runners de varios repos) y el E2E copia el repo a su contenedor en vez de montarlo, así que no depende de que el daemon vea las rutas del runner. |
| BuildKit                                                                                                                                          | El Dockerfile del sandbox usa `COPY --chmod`; el workflow instala buildx (versión y checksum fijos) si el runner no lo trae.                                                                                                                                      |
| `curl`, `git`, `python3`, `docker` CLI (la imagen base de Runner Fleet, alineada con `ubuntu-24.04`)                                              | Bun, Node y just los instala el propio workflow.                                                                                                                                                                                                                  |
| Al menos ~8 GB de disco libre para imágenes de prueba                                                                                             | El E2E construye la imagen del sandbox (Chrome) y la de la app, y las borra al terminar.                                                                                                                                                                          |

Un ejemplo de entrada en el `config.yaml` de Runner Fleet:

```yaml
runners:
  container_mode: true
  items:
    - name: agents-1
      target_type: repo
      target: AngelMaldonado/agents
      labels: [agents] # GitHub fija los labels al registrar: en uno ya registrado, agrégalo en Settings → Runners o por la API
      # job_docker_backend: dind (por omisión) o host-socket; los dos sirven
```

Los runners propios ejecutan el código que corre en ellos con acceso a un Docker de reko-3, y el repo es público. Por eso una PR desde un fork nunca debe llegar a ellos:

- Los jobs que van al runner corren sólo para pushes a `main`, lanzamientos a mano (`workflow_dispatch`) y PRs de ramas de este mismo repo (su `if`).
- Eso no basta solo: una PR de fork corre el workflow que trae, editado si quiere. Lo que de verdad lo cierra es GitHub: **Settings → Actions → General → «Require approval for all external contributors»** (API: `actions/permissions/fork-pr-contributor-approval` = `all_external_contributors`). Nunca apruebes el workflow de una PR de fork sin leer qué cambia en `.github/`. Comparten daemon con Komodo y con los sandboxes de prueba de dev; los contenedores de CI llevan etiquetas propias (`agents.ci`, la red del E2E) y se borran al terminar. Nunca se deben podar imágenes del host: los agentes aprobados fijan IDs inmutables.

El Mac coordina mediante `gh` y la API Komodo, usando versiones de herramientas/dependencias fijadas. No construye imágenes ni recibe la clave privada de firma. No hay runner JIT, workflow de publicación ni servidor Git temporal. El proceso debe seguir abierto para completar la publicación; una desconexión no revierte ni necesariamente cancela operaciones remotas.

## Recursos Komodo (reko-5)

- Stack **`agents`**: producción. El release sólo reescribe su compose (`file_contents`) y lo despliega; su Environment (PIN, llaves, contraseñas, CA del proxy) se administra a mano.
- Stack **`agents-firma`**: vacío entre releases (`services: {}`, sin Environment), en el servidor reko-5. El release lo llena con el compose de cosign y `[[COSIGN_PRIVATE_KEY_B64]]`/`[[COSIGN_PASSWORD]]`, lo despliega, y al terminar lo destruye, vacía su Environment y borra su `.env` de `/etc/komodo/stacks/agents-firma/` dentro de `komodo-periphery-1`.
- Variables **`COSIGN_PRIVATE_KEY_B64`** y **`COSIGN_PASSWORD`**: la llave de firma de la organización (la misma de asterion; su pública es `release/cosign.pub`, huella `cosignPublicKeySha256` de `release/config.json`).
- La API key del ítem de 1Password necesita **Read + Write + Execute** sobre los dos stacks. Nada más.
- Los Repos `agents-app`, `agents-sandbox` y `agents-proxy` del flujo anterior ya no se usan.

## Credenciales

- 1Password, bóveda **Cuby**, ítem **Agents Release**, campos `key` y `secret`: sólo a memoria del proceso y tapados en lo que se imprime. Sin 1Password: `AGENTS_RELEASE_KOMODO_KEY` y `AGENTS_RELEASE_KOMODO_SECRET`.
- El registry (`registry.cubytest.space`): la sesión de Docker de reko-5 (`~/.docker/config.json`), que también montan la firma y la verificación (sólo lectura).
- La llave privada de cosign nunca sale de Komodo ni pasa por la Mac.

## Requisitos de reko-5

- El bloqueo de salida del host cubre `agents-dev-sbx` (y `agents-prd-sbx`): `~/dev/work/reko-3/inventory/host_vars/reko-5/main.yml`. Las computadoras de prueba quedan igual de aisladas que las de producción; el runner y la app de prueba usan DNS públicos.
- Docker con buildx y unos 10 GB libres para las tres imágenes y la red de prueba.
- Un release a la vez: `agents-release.lock` en el directorio de git (el bridge de prueba y el stack de firma son únicos).
