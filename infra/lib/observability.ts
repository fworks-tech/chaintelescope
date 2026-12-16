import * as cloudwatch from "aws-cdk-lib/aws-cloudwatch";
import * as actions from "aws-cdk-lib/aws-cloudwatch-actions";
import * as logs from "aws-cdk-lib/aws-logs";
import * as sns from "aws-cdk-lib/aws-sns";
import { Duration, type Stack } from "aws-cdk-lib";
import type { DataOutput } from "./data.js";
import type { JobsOutput } from "./jobs.js";

/**
 * One SNS topic; every alarm pages it. Subscribe an operator e-mail after
 * the first deploy (`aws sns subscribe`). Thresholds are dev-baseline
 * guesses — tune from a week of traffic before calling them SLOs.
 *
 * ECS/ALB alarms (Alb5xx, Target5xx, EcsCpu, EcsMemory) went away with
 * the #244 decommission; EC2 instance health is covered by the SSM
 * deploy's own /healthz check and the public smokes in deploy-ec2.yml.
 */
export function buildObservability(
  stack: Stack,
  data: DataOutput,
  jobs: JobsOutput,
): void {
  const topic = new sns.Topic(stack, "Alarms", {
    displayName: "chaintelescope-alarms",
  });
  const alarmAction = new actions.SnsAction(topic);
  const period = Duration.minutes(5);

  const alarms: cloudwatch.Alarm[] = [
    new cloudwatch.Alarm(stack, "RdsCpu", {
      metric: data.db.metricCPUUtilization({ period }),
      threshold: 80,
      evaluationPeriods: 2,
    }),
    new cloudwatch.Alarm(stack, "RdsConnections", {
      metric: data.db.metricDatabaseConnections({ period }),
      threshold: 80,
      evaluationPeriods: 2,
    }),
    new cloudwatch.Alarm(stack, "RdsStorage", {
      metric: data.db.metricFreeStorageSpace({ period }),
      threshold: 2_000_000_000,
      evaluationPeriods: 1,
      comparisonOperator:
        cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
    }),
    new cloudwatch.Alarm(stack, "NewsJobTargetErrors", {
      // EventBridge invokes the AwsApi target Lambda asynchronously, so a
      // delivered event does not prove SendCommand succeeded (e.g. an
      // IAM AccessDenied inside the Lambda). No command would run, so
      // neither FailedInvocations below nor the traceback filter could
      // ever see that failure — alarm on the Lambda itself.
      metric: jobs.newsTargetFunction.metricErrors({
        period: Duration.hours(1),
        statistic: "Sum",
      }),
      threshold: 1,
      evaluationPeriods: 1,
    }),
    new cloudwatch.Alarm(stack, "NewsJobFailed", {
      // No L2 metric helper on events.Rule here: FailedInvocations lives in
      // the AWS/Events namespace, dimensioned by rule name.
      metric: new cloudwatch.Metric({
        namespace: "AWS/Events",
        metricName: "FailedInvocations",
        dimensionsMap: { RuleName: jobs.newsRule.ruleName },
        period,
        statistic: "Sum",
      }),
      threshold: 1,
      evaluationPeriods: 1,
    }),
    new cloudwatch.Alarm(stack, "NewsJobCrashed", {
      // FailedInvocations only covers launch failures; the writer crashing
      // (DB down, bad image, all feeds failed) surfaces as a Python
      // traceback on stderr, which lands in the job log group.
      metric: new logs.MetricFilter(stack, "NewsJobTracebacks", {
        logGroup: jobs.logGroup,
        metricNamespace: "ChainTelescope/Jobs",
        metricName: "NewsJobTraceback",
        filterPattern: logs.FilterPattern.literal("Traceback"),
        metricValue: "1",
      }).metric({
        period: Duration.hours(1),
        statistic: "Sum",
      }),
      threshold: 1,
      evaluationPeriods: 1,
    }),
  ];

  for (const alarm of alarms) {
    alarm.addAlarmAction(alarmAction);
  }
}
