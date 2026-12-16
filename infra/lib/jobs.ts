import * as ecr from "aws-cdk-lib/aws-ecr";
import * as events from "aws-cdk-lib/aws-events";
import * as targets from "aws-cdk-lib/aws-events-targets";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as logs from "aws-cdk-lib/aws-logs";
import type { Stack } from "aws-cdk-lib";
import type { Ec2DemoOutput } from "./ec2-demo.js";

export interface JobsOutput {
  /** Hourly RSS ingest rule; observability alarms on its failed invocations. */
  readonly newsRule: events.Rule;
  /** Writer logs (SSM command output); observability counts tracebacks. */
  readonly logGroup: logs.LogGroup;
  /**
   * The AwsApi target Lambda EventBridge invokes to call SendCommand.
   * EventBridge delivery succeeding does not prove the SDK call did, so
   * observability alarms on this function's errors separately.
   */
  readonly newsTargetFunction: lambda.IFunction;
}

/**
 * Hourly Python news ingest on the EC2 demo instance: EventBridge invokes
 * SSM SendCommand (AWS-RunShellScript) at minute 0, which pulls the writer
 * image (`chaintelescope/news-job:latest`, multi-arch — pre-created repo,
 * pushed by hand per infra/README.md) and runs it with the instance's
 * `/opt/ct/.env`, materialised by the deploy script with the PG* parts.
 * Writes are idempotent (`ON CONFLICT (content_hash) DO NOTHING`), so an
 * at-least-once rerun after a failed invocation is safe.
 *
 * Replaces the former run-to-complete Fargate task when ECS was
 * decommissioned (#244): the instance already has the DB route, secrets
 * access, and ECR pull (grant in ec2-demo.ts), so no extra network/SG
 * surface is needed. Command stdout/stderr lands in the log group below
 * via SSM's CloudWatchOutputConfig.
 */
export function buildNewsJob(
  stack: Stack,
  ec2Demo: Ec2DemoOutput,
): JobsOutput {
  const repo = ecr.Repository.fromRepositoryName(
    stack,
    "NewsJobRepo",
    "chaintelescope/news-job",
  );

  const logGroup = new logs.LogGroup(stack, "NewsJobLogGroup", {
    // Explicit name: the runbook tails this group, and the failure alarm
    // filters it. A CFN-generated name would break both.
    logGroupName: "/aws/ssm/news-job",
    retention: logs.RetentionDays.ONE_WEEK,
  });
  // The SSM agent streams command output to CloudWatch as the instance.
  // grantWrite covers CreateLogStream/PutLogEvents; streaming init also
  // tries CreateLogGroup and falls back to DescribeLogGroups, and both
  // must be allowed or SSM silently disables output streaming.
  // DescribeLogGroups does not support resource-level scoping.
  logGroup.grantWrite(ec2Demo.instance.role);
  const instanceRole = ec2Demo.instance.role as iam.Role;
  instanceRole.addToPolicy(
    new iam.PolicyStatement({
      actions: ["logs:CreateLogGroup"],
      resources: [logGroup.logGroupArn],
    }),
  );
  instanceRole.addToPolicy(
    new iam.PolicyStatement({
      actions: ["logs:DescribeLogGroups"],
      resources: ["*"],
    }),
  );

  const registryHost =
    `${stack.account}.dkr.ecr.${stack.region}.amazonaws.com`;
  const image = `${repo.repositoryUri}:latest`;
  const commands = [
    "set -e",
    "umask 077",
    "cd /opt/ct",
    `aws ecr get-login-password --region ${stack.region} | docker login --username AWS --password-stdin ${registryHost} >/dev/null`,
    `docker pull ${image}`,
    // Only the PG* parts reach the writer — /opt/ct/.env also holds the
    // JWT secret and pepper, which the news job must never see.
    "grep -E '^(PGHOST|PGPORT|PGUSER|PGPASSWORD|PGDATABASE)=' .env > news.env",
    // Image CMD is `python -m src.data.news.writer`.
    `docker run --rm --env-file /opt/ct/news.env ${image}`,
  ];

  const newsRule = new events.Rule(stack, "NewsJobSchedule", {
    description: "Hourly news ingest (RSS feeds into news_items)",
    schedule: events.Schedule.cron({ minute: "0" }),
  });
  newsRule.addTarget(
    new targets.AwsApi({
      service: "SSM",
      action: "SendCommand",
      parameters: {
        DocumentName: "AWS-RunShellScript",
        TimeoutSeconds: 900,
        InstanceIds: [ec2Demo.instance.instanceId],
        Parameters: { commands },
        CloudWatchOutputConfig: {
          CloudWatchOutputEnabled: true,
          CloudWatchLogGroupName: logGroup.logGroupName,
        },
      },
      policyStatement: new iam.PolicyStatement({
        actions: ["ssm:SendCommand"],
        resources: [
          `arn:aws:ssm:${stack.region}::document/AWS-RunShellScript`,
          `arn:aws:ssm:${stack.region}:${stack.account}:managed-instance/${ec2Demo.instance.instanceId}`,
          `arn:aws:ec2:${stack.region}:${stack.account}:instance/${ec2Demo.instance.instanceId}`,
        ],
      }),
    }),
  );

  // AwsApi binds a stack-level singleton Lambda (found by its fixed
  // uuid, not under the rule node); surface it for the target-errors
  // alarm. It is the only Lambda this stack creates, and synth fails
  // loud if that ever stops holding.
  const newsTargetFunction = stack.node
    .findAll()
    .find((c): c is lambda.Function => c instanceof lambda.Function);
  if (newsTargetFunction === undefined) {
    throw new Error("AwsApi target Lambda not found in the stack");
  }

  return { newsRule, logGroup, newsTargetFunction };
}
