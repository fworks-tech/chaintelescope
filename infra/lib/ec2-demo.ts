import * as cdk from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as ecr from "aws-cdk-lib/aws-ecr";
import * as iam from "aws-cdk-lib/aws-iam";
import * as secretsmanager from "aws-cdk-lib/aws-secretsmanager";
import type { Stack } from "aws-cdk-lib";
import { DB_NAME, type DataOutput } from "./data.js";
import type { NetworkOutput } from "./network.js";

export interface Ec2DemoOutput {
  readonly instance: ec2.Instance;
  readonly deployRole: iam.Role;
}

interface Ec2DemoProps {
  readonly webOrigin: string;
  readonly apiHostname: string;
}

/**
 * Single-instance deployment: one t4g.micro running the API (ECR image)
 * + Postgres on the existing RDS, behind Caddy (automatic HTTPS). Replaces
 * ALB+Fargate (~$35/mo) with ~$8/mo for a single-user workload.
 *
 * Production API host since the Dec 2026 DNS cutover (#244); the ECS/ALB
 * stack was decommissioned in the same change. Deploys run through SSM
 * SendCommand from GitHub Actions (.github/workflows/deploy-ec2.yml) —
 * no SSH ingress at all. The hourly news writer also runs here (jobs.ts).
 */
export function buildEc2Demo(
  stack: Stack,
  network: NetworkOutput,
  data: DataOutput,
  props: Ec2DemoProps,
): Ec2DemoOutput {
  const repo = ecr.Repository.fromRepositoryName(
    stack,
    "ApiRepoForEc2",
    "chaintelescope/api",
  );
  const appSecrets = secretsmanager.Secret.fromSecretNameV2(
    stack,
    "AppSecretsForEc2",
    "chaintelescope/app-secrets",
  );

  const instanceRole = new iam.Role(stack, "Ec2DemoRole", {
    assumedBy: new iam.ServicePrincipal("ec2.amazonaws.com"),
    managedPolicies: [
      iam.ManagedPolicy.fromAwsManagedPolicyName(
        "AmazonSSMManagedInstanceCore",
      ),
    ],
  });
  // The deploy script (user-data) fetches app + DB secrets and pulls the
  // image from ECR at runtime; nothing secret is baked into the instance.
  appSecrets.grantRead(instanceRole);
  // oxlint-disable-next-line no-non-null-assertion
  data.db.secret!.grantRead(instanceRole);
  repo.grantPull(instanceRole);
  // The hourly news writer (jobs.ts) runs its image from this instance.
  const newsRepo = ecr.Repository.fromRepositoryName(
    stack,
    "NewsRepoForEc2",
    "chaintelescope/news-job",
  );
  newsRepo.grantPull(instanceRole);

  const securityGroup = new ec2.SecurityGroup(stack, "Ec2DemoSg", {
    vpc: network.vpc,
    description: "Public web (80/443) only; no SSH, SSM for access",
  });
  securityGroup.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(80));
  securityGroup.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(443));
  data.db.connections.allowFrom(
    securityGroup,
    ec2.Port.tcp(5432),
    "EC2 demo instance to Postgres",
  );

  const userData = ec2.UserData.forLinux();
  userData.addCommands(
    "set -euo pipefail",
    "dnf install -y docker awscli",
    "systemctl enable --now docker",
    // AL2023 ships no Compose plugin; pin one (aarch64 for t4g).
    // >= v2.30.0 required for env_file `format: raw` (below).
    "mkdir -p /usr/local/lib/docker/cli-plugins",
    "curl -sSfL https://github.com/docker/compose/releases/download/v2.32.4/docker-compose-linux-aarch64 -o /usr/local/lib/docker/cli-plugins/docker-compose",
    "chmod +x /usr/local/lib/docker/cli-plugins/docker-compose",
    "mkdir -p /opt/ct",
    "cat > /opt/ct/env.sh <<'EOF'",
    `export AWS_REGION=${stack.region}`,
    `export PGHOST=${data.db.dbInstanceEndpointAddress}`,
    `export PGPORT=${data.db.dbInstanceEndpointPort}`,
    `export PGDATABASE=${DB_NAME}`,
    `export CORS_ORIGINS=${props.webOrigin}`,
    `export APP_SECRETS_ARN=${appSecrets.secretArn}`,
    // oxlint-disable-next-line no-non-null-assertion
    `export DB_SECRETS_ARN=${data.db.secret!.secretArn}`,
    `export ECR_REPO=${repo.repositoryUri}`,
    "EOF",
    "cat > /opt/ct/Caddyfile <<'EOF'",
    `${props.apiHostname} {`,
    // Caddy runs in its own container: use the Compose service name, not
    // the host loopback (finding: proxy to service name).
    "  reverse_proxy api:3000",
    "}",
    "EOF",
    "cat > /opt/ct/docker-compose.yml <<'EOF'",
    "services:",
    "  api:",
    "    image: ${ECR_REPO}:${IMAGE_TAG:-latest}",
    // Raw format: secret values containing `$` are never interpolated.
    "    env_file:",
    "      - path: .env",
    "        format: raw",
    "    restart: unless-stopped",
    "  caddy:",
    "    image: caddy:2-alpine",
    "    ports: ['80:80', '443:443']",
    "    volumes: ['./Caddyfile:/etc/caddy/Caddyfile:ro', 'caddy_data:/data']",
    "    restart: unless-stopped",
    "volumes: { caddy_data: {} }",
    "EOF",
  );

  const instance = new ec2.Instance(stack, "Ec2Demo", {
    instanceType: ec2.InstanceType.of(
      ec2.InstanceClass.BURSTABLE4_GRAVITON,
      ec2.InstanceSize.MICRO,
    ),
    // shortcut: pinned to the AMI the live instance was created with, so a
    // stack deploy never replaces the instance just because AL2023 rotated
    // its "latest" image. Upgrade deliberately (accept the documented
    // replacement + re-dispatch flow) before this AMI's 2027-03-11
    // deprecation; single-region stack, so one hard-coded ID is enough.
    machineImage: ec2.MachineImage.genericLinux({
      "us-east-1": "ami-04551ee2e173d09f3",
    }),
    vpc: network.vpc,
    vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
    securityGroup,
    role: instanceRole,
    userData,
    // UserData rewrites /opt/ct/env.sh + compose config; without replacement
    // an existing instance would keep serving the old values forever.
    userDataCausesReplacement: true,
    blockDevices: [
      {
        deviceName: "/dev/xvda",
        volume: ec2.BlockDeviceVolume.ebs(20, {
          encrypted: true,
          volumeType: ec2.EbsDeviceVolumeType.GP3,
        }),
      },
    ],
  });

  // Hardcoded-AMI template warning, acknowledged: the pin above is the
  // point (see the machineImage comment), not an oversight.
  cdk.Validations.of(instance).acknowledge({
    id: "CloudFormation-Validate::W9010",
    reason:
      "AMI pinned to the deployed image to avoid instance replacement on AL2023 rotation; upgrade deliberately before its 2027-03-11 deprecation",
  });

  const elasticIp = new ec2.CfnEIP(stack, "Ec2DemoEip", { domain: "vpc" });
  new ec2.CfnEIPAssociation(stack, "Ec2DemoEipAssoc", {
    allocationId: elasticIp.attrAllocationId,
    instanceId: instance.instanceId,
  });

  // GitHub OIDC deploy role: assumes only from this repo's main branch and
  // can only push the API image + SendCommand SSM to instances of this
  // account (instance scoping tightened by docs after first deploy).
  const oidcProvider = iam.OpenIdConnectProvider.fromOpenIdConnectProviderArn(
    stack,
    "GithubOidc",
    `arn:aws:iam::${stack.account}:oidc-provider/token.actions.githubusercontent.com`,
  );
  const deployRole = new iam.Role(stack, "Ec2DeployRole", {
    roleName: "chaintelescope-gha-deploy-ec2",
    assumedBy: new iam.FederatedPrincipal(
      oidcProvider.openIdConnectProviderArn,
      {
        "StringEquals": {
          "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
          // Exact immutable subjects only (no cross-repo wildcard): the
          // legacy name shape and the current owner@id/repo@id shape.
          "token.actions.githubusercontent.com:sub": [
            "repo:fworks-tech/chaintelescope:ref:refs/heads/main",
            "repo:fworks-tech@38725315/chaintelescope@1236218314:ref:refs/heads/main",
          ],
        },
      },
      "sts:AssumeRoleWithWebIdentity",
    ),
  });
  repo.grantPush(deployRole);
  // grantPush omits BatchGetImage, which buildx needs for the manifest HEAD
  // request before uploading (the same gap the live ECS role hit).
  deployRole.addToPolicy(
    new iam.PolicyStatement({
      sid: "EcrManifestHead",
      actions: ["ecr:BatchGetImage"],
      resources: [repo.repositoryArn],
    }),
  );
  // SendCommand is scoped to this instance + the RunShellScript document;
  // the invocation-status actions do not support resource-level scoping.
  deployRole.addToPolicy(
    new iam.PolicyStatement({
      sid: "SsmDeployScoped",
      actions: ["ssm:SendCommand"],
      resources: [
        `arn:aws:ssm:${stack.region}:${stack.account}:managed-instance/${instance.instanceId}`,
        // The workflow targets the EC2 instance ID, which SSM authorizes
        // against the EC2 instance ARN resource type.
        `arn:aws:ec2:${stack.region}:${stack.account}:instance/${instance.instanceId}`,
        `arn:aws:ssm:${stack.region}::document/AWS-RunShellScript`,
      ],
    }),
  );
  deployRole.addToPolicy(
    new iam.PolicyStatement({
      sid: "SsmDeployStatus",
      actions: ["ssm:GetCommandInvocation", "ssm:CancelCommand"],
      resources: ["*"],
    }),
  );

  new cdk.CfnOutput(stack, "Ec2DemoInstanceId", {
    value: instance.instanceId,
    description: "Set as repo variable EC2_INSTANCE_ID",
  });
  new cdk.CfnOutput(stack, "Ec2DeployRoleArn", {
    value: deployRole.roleArn,
    description: "Set as repo variable AWS_DEPLOY_ROLE_ARN_EC2",
  });
  new cdk.CfnOutput(stack, "Ec2DemoPublicDns", {
    value: instance.instancePublicDnsName,
  });
  new cdk.CfnOutput(stack, "Ec2DemoElasticIp", {
    value: elasticIp.ref,
    description: "Point the api DNS A record here at cutover",
  });

  return { instance, deployRole };
}
