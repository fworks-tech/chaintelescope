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
 * Single-instance demo deployment: one t4g.micro running the API (ECR image)
 * + Postgres on the existing RDS, behind Caddy (automatic HTTPS). Replaces
 * ALB+Fargate (~$35/mo) with ~$8/mo for a single-user workload.
 *
 * This construct only *adds* resources; the ECS stack stays untouched until
 * an explicit cutover (DNS flip) and decommission (see infra/README.md).
 * Deploys run through SSM SendCommand from GitHub Actions
 * (.github/workflows/deploy-ec2.yml) — no SSH ingress at all.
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

  const securityGroup = new ec2.SecurityGroup(stack, "Ec2DemoSg", {
    vpc: network.vpc,
    description: "Public web (80/443) only; no SSH, SSM for access",
  });
  securityGroup.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(80));
  securityGroup.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(443));

  const userData = ec2.UserData.forLinux();
  userData.addCommands(
    "set -euo pipefail",
    "dnf install -y docker awscli",
    "systemctl enable --now docker",
    "mkdir -p /opt/ct",
    "cat > /opt/ct/env.sh <<'EOF'",
    `PGHOST=${data.db.dbInstanceEndpointAddress}`,
    `PGPORT=${data.db.dbInstanceEndpointPort}`,
    `PGDATABASE=${DB_NAME}`,
    `CORS_ORIGINS=${props.webOrigin}`,
    `APP_SECRETS_ARN=${appSecrets.secretArn}`,
    // oxlint-disable-next-line no-non-null-assertion
    `DB_SECRETS_ARN=${data.db.secret!.secretArn}`,
    `ECR_REPO=${repo.repositoryUri}`,
    "EOF",
    "cat > /opt/ct/Caddyfile <<'EOF'",
    `${props.apiHostname} {`,
    "  reverse_proxy 127.0.0.1:3000",
    "}",
    "EOF",
    "cat > /opt/ct/docker-compose.yml <<'EOF'",
    "services:",
    "  api:",
    "    image: ${ECR_REPO}:${IMAGE_TAG:-latest}",
    "    env_file: .env",
    "    ports: ['127.0.0.1:3000:3000']",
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
    machineImage: new ec2.AmazonLinuxImage({
      generation: ec2.AmazonLinuxGeneration.AMAZON_LINUX_2023,
      edition: ec2.AmazonLinuxEdition.STANDARD,
      cpuType: ec2.AmazonLinuxCpuType.ARM_64,
    }),
    vpc: network.vpc,
    vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
    securityGroup,
    role: instanceRole,
    userData,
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
        },
        "StringLike": {
          // Both sub shapes: GitHub emits repo:owner/repo:ref:… and the
          // newer repo:owner@id/repo@id:ref:…
          "token.actions.githubusercontent.com:sub": [
            "repo:fworks-tech/chaintelescope:ref:refs/heads/main",
            "repo:fworks-tech@*:ref:refs/heads/main",
          ],
        },
      },
      "sts:AssumeRoleWithWebIdentity",
    ),
  });
  repo.grantPush(deployRole);
  deployRole.addToPolicy(
    new iam.PolicyStatement({
      sid: "SsmDeploy",
      actions: ["ssm:SendCommand", "ssm:GetCommandInvocation"],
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
