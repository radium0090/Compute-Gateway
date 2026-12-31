import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { parse } from 'yaml';

interface Workflow {
  readonly on?: unknown;
  readonly permissions?: Readonly<Record<string, unknown>>;
  readonly jobs?: Readonly<
    Record<
      string,
      {
        readonly ['timeout-minutes']?: unknown;
        readonly environment?: unknown;
        readonly if?: unknown;
        readonly permissions?: Readonly<Record<string, unknown>>;
        readonly steps?: readonly {
          readonly uses?: unknown;
          readonly run?: unknown;
        }[];
      }
    >
  >;
}

interface HelmValues {
  readonly existingSecret?: unknown;
  readonly image?: { readonly tag?: unknown };
  readonly runtime?: {
    readonly totalTimeoutMs?: unknown;
    readonly shutdownGraceMs?: unknown;
  };
  readonly preStopDelaySeconds?: unknown;
  readonly terminationGracePeriodSeconds?: unknown;
}

const root = new URL('../', import.meta.url);
const pinnedActionPattern = new RegExp(
  '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_./-]+)*@[a-f0-9]{40}$',
  'u',
);

async function read(relativePath: string): Promise<string> {
  return readFile(new URL(relativePath, root), 'utf8');
}

function assert(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(`Operations validation failed: ${message}`);
}

async function validateWorkflows(): Promise<void> {
  const directory = new URL('.github/workflows/', root);
  const files = (await readdir(directory))
    .filter((file) => file.endsWith('.yml') || file.endsWith('.yaml'))
    .sort();
  assert(files.length >= 5, 'expected the documented workflow baseline');
  for (const file of files) {
    const workflow = parse(
      await read(join('.github/workflows', file)),
    ) as Workflow | null;
    assert(workflow !== null, `${file} is empty`);
    assert(
      workflow.permissions?.contents === 'read',
      `${file} must default to contents: read`,
    );
    const triggers = workflow.on;
    assert(
      !(
        typeof triggers === 'object' &&
        triggers !== null &&
        'pull_request_target' in triggers
      ),
      `${file} must not use pull_request_target`,
    );
    const jobs = Object.entries(workflow.jobs ?? {});
    assert(jobs.length > 0, `${file} has no jobs`);
    for (const [jobName, job] of jobs) {
      assert(
        typeof job['timeout-minutes'] === 'number' &&
          job['timeout-minutes'] > 0,
        `${file}:${jobName} must set a timeout`,
      );
      for (const step of job.steps ?? []) {
        if (step.uses === undefined) continue;
        assert(
          typeof step.uses === 'string' && pinnedActionPattern.test(step.uses),
          `${file} action ${
            typeof step.uses === 'string' ? step.uses : '<non-string>'
          } is not pinned to a full SHA`,
        );
      }
    }
  }

  const awsStagingSource = await read('.github/workflows/aws-staging.yml');
  const awsStaging = parse(awsStagingSource) as Workflow | null;
  const connectivity = awsStaging?.jobs?.connectivity;
  assert(
    connectivity?.environment === 'aws-staging',
    'AWS staging connectivity must use the protected aws-staging environment',
  );
  assert(
    connectivity.permissions?.contents === 'read' &&
      connectivity.permissions['id-token'] === 'write',
    'AWS staging connectivity must grant only contents:read and id-token:write',
  );
  assert(
    awsStagingSource.includes('vars.AWS_ROLE_ARN') &&
      awsStagingSource.includes('vars.EC2_INSTANCE_ID'),
    'AWS staging workflow must receive resource identifiers from environment variables',
  );
  assert(
    !/(AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY|EC2_SSH_PRIVATE_KEY)/u.test(
      awsStagingSource,
    ),
    'AWS staging workflow must not use long-lived cloud or SSH credentials',
  );

  const awsBootstrapSource = await read(
    '.github/workflows/aws-staging-bootstrap.yml',
  );
  const awsBootstrap = parse(awsBootstrapSource) as Workflow | null;
  const bootstrap = awsBootstrap?.jobs?.bootstrap;
  assert(
    bootstrap?.environment === 'aws-staging',
    'AWS staging bootstrap must use the protected aws-staging environment',
  );
  assert(
    bootstrap.permissions?.contents === 'read' &&
      bootstrap.permissions['id-token'] === 'write',
    'AWS staging bootstrap must grant only contents:read and id-token:write',
  );
  assert(
    awsBootstrapSource.includes('vars.RCG_SECRET_ARN') &&
      awsBootstrapSource.includes('aws secretsmanager get-secret-value') &&
      awsBootstrapSource.includes('keys | sort | join(",")'),
    'AWS staging bootstrap must inspect only the configured secret schema',
  );
  assert(
    !/(AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY|EC2_SSH_PRIVATE_KEY)/u.test(
      awsBootstrapSource,
    ),
    'AWS staging bootstrap must not use long-lived cloud or SSH credentials',
  );

  const awsDeploySource = await read(
    '.github/workflows/aws-staging-deploy.yml',
  );
  const awsDeploy = parse(awsDeploySource) as Workflow | null;
  const deploy = awsDeploy?.jobs?.deploy;
  assert(
    deploy?.environment === 'aws-staging',
    'AWS staging deploy must use the protected aws-staging environment',
  );
  assert(
    deploy.permissions?.contents === 'read' &&
      deploy.permissions['id-token'] === 'write',
    'AWS staging deploy must grant only contents:read and id-token:write',
  );
  assert(
    awsDeploySource.includes('[[ "$GITHUB_REF" == refs/heads/main ]]') &&
      awsDeploySource.includes('scripts/deploy-aws-staging.sh') &&
      awsDeploySource.includes('^sha256:[0-9a-f]{64}$') &&
      awsDeploySource.includes('RCG_RELEASE_IMAGE'),
    'AWS staging deploy must execute the exact protected main deployment script and accept only immutable release digests',
  );
  assert(
    !/(AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY|EC2_SSH_PRIVATE_KEY)/u.test(
      awsDeploySource,
    ),
    'AWS staging deploy must not use long-lived cloud or SSH credentials',
  );

  const awsVerifySource = await read(
    '.github/workflows/aws-staging-verify.yml',
  );
  const awsVerify = parse(awsVerifySource) as Workflow | null;
  const verify = awsVerify?.jobs?.verify;
  assert(
    verify?.environment === 'aws-staging',
    'AWS staging verification must use the protected aws-staging environment',
  );
  assert(
    verify.permissions?.contents === 'read' &&
      verify.permissions['id-token'] === 'write',
    'AWS staging verification must grant only contents:read and id-token:write',
  );
  assert(
    awsVerifySource.includes('[[ "$GITHUB_REF" == refs/heads/main ]]') &&
      awsVerifySource.includes('scripts/verify-aws-staging.sh'),
    'AWS staging verification must execute the exact protected main verification script',
  );
  assert(
    !/(AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY|EC2_SSH_PRIVATE_KEY)/u.test(
      awsVerifySource,
    ),
    'AWS staging verification must not use long-lived cloud or SSH credentials',
  );

  const awsProductionSource = await read(
    '.github/workflows/aws-production-deploy.yml',
  );
  const awsProduction = parse(awsProductionSource) as Workflow | null;
  const productionDeploy = awsProduction?.jobs?.deploy;
  assert(
    productionDeploy?.environment === 'aws-production',
    'AWS production deploy must use the protected aws-production environment',
  );
  assert(
    productionDeploy.permissions?.contents === 'read' &&
      productionDeploy.permissions['id-token'] === 'write',
    'AWS production deploy must grant only contents:read and id-token:write',
  );
  assert(
    awsProductionSource.includes('[[ "$GITHUB_REF" == refs/heads/main ]]') &&
      awsProductionSource.includes('scripts/deploy-aws-production.sh') &&
      awsProductionSource.includes('vars.RCG_PUBLIC_HOST') &&
      awsProductionSource.includes('vars.RCG_BACKUP_BUCKET'),
    'AWS production deploy must execute the protected main deployment for the configured host',
  );
  assert(
    !/(AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY|EC2_SSH_PRIVATE_KEY)/u.test(
      awsProductionSource,
    ),
    'AWS production workflow must not use long-lived cloud or SSH credentials',
  );

  const xserverSource = await read(
    '.github/workflows/xserver-production-deploy.yml',
  );
  const xserver = parse(xserverSource) as Workflow | null;
  const deployJob = xserver?.jobs?.deploy;
  const publicVerifier = xserver?.jobs?.public_verify;
  assert(
    deployJob?.environment === 'xserver-production' &&
      publicVerifier?.environment === 'xserver-production' &&
      deployJob.if === "inputs.operation != 'first-public-verify'" &&
      publicVerifier.if === "inputs.operation == 'first-public-verify'" &&
      publicVerifier.permissions?.['id-token'] === undefined &&
      !/secrets\.|tailscale\/|join-xserver-tailnet|ssh -|scp -/u.test(
        JSON.stringify(publicVerifier),
      ),
    'XServer deploy and public verification must use separate protected jobs, with no private access in the public verifier',
  );
  const remoteCommands = (deployJob.steps ?? [])
    .flatMap((step) =>
      typeof step.run === 'string'
        ? step.run.replace(/\\\n\s*/gu, ' ').split('\n')
        : [],
    )
    .map((line) => line.trim())
    .filter((line) => /^(?:ssh|scp) /u.test(line));
  assert(
    remoteCommands.length >= 7 &&
      remoteCommands.every((line) =>
        /^(?:ssh|scp) -F "\$HOME\/\.ssh\/xserver_config" .*rax-xserver-target/u.test(
          line,
        ),
      ),
    'Every production remote command, including rollback, must use the pinned Tailnet SSH configuration',
  );
  const xserverRelease = await read('scripts/verify-xserver-release.sh');
  const xserverHost = await read('scripts/verify-xserver-host-preflight.sh');
  const xserverSsh = await read('scripts/configure-xserver-ssh-target.sh');
  const xserverTailnet = await read('scripts/join-xserver-tailnet.sh');
  assert(
    xserverSource.includes('scripts/deploy-xserver.sh') &&
      xserverSource.includes('secrets.XSERVER_SSH_PRIVATE_KEY') &&
      xserverSource.includes('vars.XSERVER_SSH_HOST_KEY') &&
      xserverSource.includes('scripts/verify-xserver-release.sh') &&
      xserverRelease.includes('git merge-base --is-ancestor') &&
      xserverSource.includes('scripts/configure-xserver-ssh-target.sh') &&
      xserverSsh.includes('HostKeyAlias %s') &&
      xserverSsh.includes('StrictHostKeyChecking yes') &&
      xserverSsh.includes('IdentitiesOnly yes') &&
      xserverSsh.includes('BindInterface tailscale0'),
    'XServer deploy must pin the host key and deploy an approved main commit',
  );
  assert(
    xserverSource.includes("if: vars.XSERVER_SSH_TRANSPORT == 'tailnet'") &&
      !xserverSource.includes('uses: tailscale/github-action') &&
      xserverSource.includes(
        '"$GITHUB_SHA:scripts/join-xserver-tailnet.sh" | bash -s -- join',
      ) &&
      xserverSource.includes(
        '"$GITHUB_SHA:scripts/join-xserver-tailnet.sh" | bash -s -- leave',
      ) &&
      xserverSource.includes(
        'XSERVER_TAILSCALE_AUDIENCE: ${{ vars.XSERVER_TAILSCALE_AUDIENCE }}',
      ) &&
      xserverTailnet.includes('sha256sum --check --status') &&
      xserverTailnet.includes(
        '--accept-routes=false --accept-dns=false --ssh=false --shields-up',
      ) &&
      xserverTailnet.includes('--advertise-tags=tag:rcg-xserver-ci') &&
      xserverTailnet.includes('?preauthorized=true&ephemeral=true') &&
      xserverTailnet.includes('--id-token="file:$oidc_file"') &&
      xserverTailnet.includes('.RouteAll == false and .CorpDNS == false') &&
      xserverSsh.includes('tailnet transport requires both OIDC settings') &&
      xserverSsh.includes('public SSH is not a fallback') &&
      xserverSsh.includes(
        'the selected VPS address does not route via tailscale0',
      ),
    'XServer deployment Tailnet access must be opt-in, short-lived, and not accept shared routes or DNS',
  );
  assert(
    xserverRelease.includes('.verification.verified == true') &&
      xserverRelease.includes('gh attestation verify') &&
      xserverRelease.includes('--source-digest "$source_commit"') &&
      xserverRelease.includes('--signer-workflow') &&
      xserverRelease.includes(
        'deploy/compose/rax-compute-gateway.yaml db/migrations',
      ) &&
      xserverSource.includes('RCG_IMAGE_SOURCE_SHA=%q'),
    'XServer must verify signed provenance and preserve the accepted runtime policy before SSH',
  );
  assert(
    xserverSource.includes('default: preflight') &&
      xserverSource.includes('< scripts/verify-xserver-host-preflight.sh') &&
      xserverSource.includes(
        "if: inputs.operation == 'private-canary' || inputs.operation == 'deploy'",
      ) &&
      xserverSource.match(/if: inputs\.operation == 'deploy'/g)?.length === 2 &&
      xserverHost.includes('no_release_files_uploaded; no_services_changed') &&
      xserverHost.includes(
        'first promotion requires the separate legacy takeover procedure',
      ),
    'XServer defaults to a read-only preflight and must not promote an unmanaged legacy installation',
  );
  const [xserverCanary, canaryProfile, legacyRollback] = await Promise.all([
    read('scripts/deploy-xserver-private-canary.sh'),
    read('deploy/xserver/private-canary.compose.yaml'),
    read('scripts/xserver-legacy-gateway-rollback.sh'),
  ]);
  assert(
    xserverSource.includes("if: inputs.operation == 'private-canary'\n") &&
      canaryProfile.includes('127.0.0.1:18194:8080') &&
      canaryProfile.includes('ports: !reset []') &&
      xserverCanary.includes(
        'compose up --detach --no-deps --no-build --pull never --wait --wait-timeout 120 gateway',
      ) &&
      xserverCanary.includes('xserver-legacy-gateway-rollback.sh restore') &&
      xserverCanary.includes('scripts/xserver-canary-checkpoint.py record') &&
      legacyRollback.includes('not bound to the operator-only port'),
    'XServer private canary must leave data and routing services in place and support private Gateway rollback',
  );

  const [xserverDeploy, xserverCaddy, xserverCompose] = await Promise.all([
    read('scripts/deploy-xserver.sh'),
    read('deploy/xserver/Caddyfile'),
    read('deploy/xserver/compose.yaml'),
  ]);
  assert(
    xserverDeploy.includes(
      'release_environment="${release_root}/.deployment.env"',
    ) &&
      xserverDeploy.includes(
        'compose_at "$previous_release" "$previous_release_environment"',
      ) &&
      xserverDeploy.includes('trap rollback_on_error EXIT') &&
      xserverDeploy.includes('selected_image="$RCG_IMAGE_REF"') &&
      xserverDeploy.includes(
        '^/opt/[a-z0-9][a-z0-9._-]*(/[a-z0-9][a-z0-9._-]*)*$',
      ),
    'XServer rollback must restore the previous release with its recorded immutable image',
  );
  assert(
    xserverDeploy.includes(
      '.services.gateway.image == $image and .services.migrate.image == $image',
    ) &&
      xserverDeploy.includes('org.opencontainers.image.revision') &&
      xserverDeploy.includes('compose up --detach --no-build') &&
      !xserverDeploy.includes('compose build'),
    'XServer production must deploy and migrate with the verified release image without rebuilding',
  );
  const xserverVerify = await read('scripts/verify-xserver-production.sh');
  const firstPublic = await read('scripts/xserver-first-public.py');
  assert(
    xserverSource.includes('scripts/verify-xserver-production.sh') &&
      xserverSource.includes('verify-xserver-production.sh staged') &&
      xserverSource.includes(
        'verify-xserver-production.sh "$VERIFICATION_PHASE"',
      ) &&
      xserverSource.includes('steps.managed_deploy.outputs.phase') &&
      xserverSource.includes('vars.XSERVER_PUBLIC_IPV4') &&
      xserverDeploy.includes('public_signup=false') &&
      xserverDeploy.includes('verification_phase=launched') &&
      xserverDeploy.includes('RCG_XSERVER_PUBLIC_OFFICE=true') &&
      /compose run --rm --no-deps -T --pull never[\s\\]+-e RCG_OFFICE_MAIL_WATCH_ENABLED=false[\s\\]+-e RCG_OFFICE_GMAIL_ENABLED=false[\s\\]+-e RCG_OFFICE_CONVERSATION_ENABLED=false[\s\\]+-e RCG_OFFICE_TELEGRAM_CHAT_ENABLED=false[\s\\]+-e RCG_OFFICE_CHAT_HISTORY_ENABLED=false[\s\\]+-e RCG_OFFICE_BACKGROUND_TASKS_ENABLED=false[\s\\]+-e RCG_OFFICE_WORKFLOW_ENABLED=false[\s\\]+migrate <\/dev\/null/u.test(
        xserverDeploy,
      ) &&
      xserverDeploy.includes(
        'up --detach --no-deps --no-build --pull never --wait --wait-timeout 300 gateway caddy',
      ) &&
      xserverVerify.includes('registration_closed') &&
      xserverSource.includes('scripts/xserver-first-public.py') &&
      xserverSource.includes('verify-xserver-production.sh launched') &&
      xserverSource.includes('first_public confirm-launch') &&
      xserverSource.includes('first_public cancel-launch') &&
      firstPublic.includes('first-public-approval.json') &&
      firstPublic.includes('.public-telegram-confirmed.json') &&
      firstPublic.includes("public_compose('stop', 'caddy'") &&
      xserverVerify.includes('%{remote_ip}') &&
      xserverVerify.includes('/health/ready') &&
      xserverVerify.includes('/ai-office') &&
      xserverVerify.includes('/console/login') &&
      xserverVerify.includes('/legal/privacy') &&
      xserverVerify.includes('/metrics" 404') &&
      xserverVerify.includes('content-security-policy'),
    'XServer deployment must verify the public product, Console, legal, health, security-header, and private-metrics boundaries',
  );
  assert(
    xserverCaddy.includes('/legal/*') && xserverCaddy.includes('/ai-office'),
    'XServer product host must expose the AI Office preview and linked legal pages',
  );
  assert(
    /@metrics path \/metrics \/metrics\/\*\s+handle @metrics \{\s+respond 404\s+\}/u.test(
      xserverCaddy,
    ),
    'XServer API ingress must terminate metrics requests before the fallback redirect',
  );
  assert(
    xserverCaddy.includes('request>uri delete') &&
      xserverCaddy.includes('request>headers delete') &&
      xserverCaddy.includes('resp_headers delete') &&
      !xserverCaddy.includes('format json'),
    'XServer edge logs must not capture verification links or credentials',
  );
  assert(
    xserverCompose.match(/host_ip: \$\{RCG_XSERVER_INGRESS_IPV4:-\}/g)
      ?.length === 2 &&
      !xserverCompose.includes('protocol: udp') &&
      xserverCaddy.includes('protocols h1 h2\n') &&
      xserverDeploy.includes('scripts/verify-xserver-public-ingress.py') &&
      xserverDeploy.indexOf('scripts/verify-xserver-public-ingress.py') <
        xserverDeploy.indexOf('compose up --detach --no-build --wait') &&
      xserverDeploy.includes('compose port --protocol tcp caddy 443') &&
      xserverDeploy.includes('no managed rollback record'),
    'XServer promotion must preserve other host listeners and require a rollback baseline for an existing installation',
  );
  assert(
    (await read('deploy/xserver/runtime.env.example')).includes(
      'RCG_TRUST_PROXY_CIDRS=10.249.254.2/32',
    ) && xserverCompose.includes('ipv4_address: 10.249.254.2'),
    'XServer must trust only the fixed private Caddy hop',
  );
}

async function validateProductionRecovery(): Promise<void> {
  const [backup, restore, monitor, deploy] = await Promise.all([
    read('scripts/backup-aws-production.sh'),
    read('scripts/verify-aws-production-backup.sh'),
    read('scripts/monitor-aws-production.sh'),
    read('scripts/deploy-aws-production.sh'),
  ]);
  assert(
    backup.includes('pg_dump') &&
      backup.includes('--server-side-encryption AES256') &&
      backup.includes('sha256sum') &&
      backup.includes('production/latest.json'),
    'production backup must create, checksum, encrypt, and publish a latest manifest',
  );
  assert(
    restore.includes('pg_restore') &&
      restore.includes('--exit-on-error') &&
      restore.includes('dropdb') &&
      restore.includes('schema_migrations') &&
      restore.includes('restore-verification-success.epoch'),
    'production restore verification must use a disposable database, verify the schema, and persist success evidence',
  );
  assert(
    monitor.includes('/health/ready') &&
      monitor.includes('ProductionDiskUsagePercent') &&
      monitor.includes('ProductionServiceReady') &&
      monitor.includes('ProductionRestoreVerificationAgeSeconds'),
    'production monitoring must report disk usage, service readiness, and restore evidence age',
  );
  assert(
    deploy.includes('rax-compute-gateway-backup.timer') &&
      deploy.includes('rax-compute-gateway-restore-verify.timer') &&
      deploy.includes('rax-compute-gateway-monitor.timer'),
    'production deployment must enable backup, restore, and monitoring timers',
  );

  const unitDirectory = new URL('deploy/systemd/', root);
  const units = (await readdir(unitDirectory)).sort();
  assert(units.length === 6, 'expected six production systemd unit files');
  const unitSources = await Promise.all(
    units.map((unit) => read(join('deploy/systemd', unit))),
  );
  assert(
    unitSources.every(
      (source) =>
        source.includes('[Unit]') &&
        (source.includes('[Service]') || source.includes('[Timer]')),
    ),
    'every production systemd unit must declare its unit type',
  );
}

async function validateMigrations(): Promise<void> {
  const entries = (await readdir(new URL('db/migrations/', root)))
    .filter((entry) => entry.endsWith('.sql'))
    .sort();
  const pattern = /^(\d{4})_[a-z0-9-]+\.sql$/u;
  assert(entries.length > 0, 'at least one PostgreSQL migration is required');
  assert(
    entries.every((entry) => pattern.test(entry)),
    'every PostgreSQL migration must use NNNN_description.sql naming',
  );
  const versions = entries.map((entry) => pattern.exec(entry)?.[1]);
  assert(
    new Set(versions).size === versions.length,
    'PostgreSQL migration versions must be unique',
  );
}

async function validateHelm(): Promise<void> {
  const chartRoot = 'deploy/helm/rax-compute-gateway/';
  const required = [
    'Chart.yaml',
    'values.yaml',
    'values.schema.json',
    'templates/deployment.yaml',
    'templates/migration-job.yaml',
    'templates/service.yaml',
    'templates/serviceaccount.yaml',
    'templates/pdb.yaml',
  ];
  await Promise.all(required.map((file) => read(`${chartRoot}${file}`)));
  const values = parse(await read(`${chartRoot}values.yaml`)) as HelmValues;
  assert(
    typeof values.existingSecret === 'string' &&
      values.existingSecret.length > 0,
    'Helm must reference an existing Secret',
  );
  assert(values.image?.tag !== 'latest', 'Helm must not use latest image tags');
  const total = values.runtime?.totalTimeoutMs;
  const shutdown = values.runtime?.shutdownGraceMs;
  const preStop = values.preStopDelaySeconds;
  const termination = values.terminationGracePeriodSeconds;
  assert(
    typeof total === 'number' &&
      typeof shutdown === 'number' &&
      typeof preStop === 'number' &&
      typeof termination === 'number' &&
      termination >=
        Math.ceil(total / 1_000) + Math.ceil(shutdown / 1_000) + preStop,
    'termination grace must cover deadline, shutdown, and preStop delay',
  );
}

async function validateContainerReferences(): Promise<void> {
  const sources = await Promise.all([
    read('Dockerfile'),
    read('docker-compose.yml'),
    read('deploy/compose/production.yaml'),
    read('deploy/xserver/compose.yaml'),
    read('deploy/helm/rax-compute-gateway/values.yaml'),
    read('deploy/kubernetes/examples/rax-compute-gateway.yaml'),
  ]);
  assert(
    !sources.some((source) => /image:\s*[^\s]+:latest(?:\s|$)/m.test(source)),
    'deployment assets must not use latest image tags',
  );
  assert(
    /^FROM node:24\.24\.0-bookworm-slim@sha256:[a-f0-9]{64} AS toolchain$/m.test(
      sources[0],
    ),
    'build image must use the pinned Node.js image digest',
  );
  assert(
    /FROM gcr\.io\/distroless\/nodejs24-debian13:nonroot@sha256:[a-f0-9]{64}/.test(
      sources[0],
    ),
    'runtime image must use the pinned nonroot distroless image',
  );
  assert(
    /image:\s*caddy:2\.11\.4-alpine@sha256:[a-f0-9]{64}/.test(sources[2]),
    'production edge must use the pinned Caddy image digest',
  );
  assert(
    /image:\s*caddy:2\.11\.4-alpine@sha256:[a-f0-9]{64}/.test(sources[3]),
    'XServer edge must use the pinned Caddy image digest',
  );
}

await validateWorkflows();
await validateProductionRecovery();
await validateMigrations();
await validateHelm();
await validateContainerReferences();
process.stdout.write('operations assets valid\n');
