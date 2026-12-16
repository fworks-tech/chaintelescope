import * as cdk from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { beforeAll, describe, expect, test } from "vitest";
import { buildData } from "../lib/data.js";
import { buildEc2Demo } from "../lib/ec2-demo.js";
import { buildNewsJob } from "../lib/jobs.js";
import { buildNetwork } from "../lib/network.js";
import { buildObservability } from "../lib/observability.js";

let template: Template;

beforeAll(() => {
  const app = new cdk.App();
  const stack = new cdk.Stack(app, "Test", {
    env: { account: "123456789012", region: "us-east-1" },
  });
  const network = buildNetwork(stack);
  const data = buildData(stack, network);
  const ec2Demo = buildEc2Demo(stack, network, data, {
    webOrigin: "https://app.example.com",
    apiHostname: "api.example.com",
  });
  const jobs = buildNewsJob(stack, ec2Demo);
  buildObservability(stack, data, jobs);
  template = Template.fromStack(stack);
}, 60_000); // CDK synth under parallel workspace load exceeds the 10s default

describe("chaintelescope stack", () => {
  test("provisions VPC, EC2, Postgres, and alarms (no ECS/ALB since #244)", () => {
    template.resourceCountIs("AWS::EC2::VPC", 1);
    template.resourceCountIs("AWS::ElasticLoadBalancingV2::LoadBalancer", 0);
    template.resourceCountIs("AWS::ECS::Service", 0);
    template.resourceCountIs("AWS::RDS::DBInstance", 1);
    template.resourceCountIs("AWS::SNS::Topic", 1);
    template.resourceCountIs("AWS::EC2::Instance", 1);
    // RDS cpu/connections/storage + news target-errors/failed/traceback.
    template.resourceCountIs("AWS::CloudWatch::Alarm", 6);
  });

  test("runs the news ingest hourly via SSM SendCommand on the instance", () => {
    template.hasResourceProperties("AWS::Events::Rule", {
      ScheduleExpression: "cron(0 * * * ? *)",
    });

    // Pin the writer run itself: the rule target must be an SSM
    // SendCommand (AWS-RunShellScript) pulling the news-job image and
    // running it with a PG*-only env file (never the full instance .env,
    // which also holds the JWT secret and pepper), streaming output to
    // CloudWatch via CloudWatchOutputConfig.
    const rules = template.findResources("AWS::Events::Rule");
    const ruleTargets = Object.values(rules)
      .filter(
        (rule) => rule?.Properties?.ScheduleExpression === "cron(0 * * * ? *)",
      )
      .flatMap((rule) => rule?.Properties?.Targets ?? []);
    const targetJson = JSON.stringify(ruleTargets);
    expect(targetJson).toContain("SendCommand");
    expect(targetJson).toContain("AWS-RunShellScript");
    expect(targetJson).toContain("chaintelescope/news-job");
    expect(targetJson).toContain("PGHOST|PGPORT|PGUSER|PGPASSWORD|PGDATABASE");
    expect(targetJson).toContain(
      "docker run --rm --env-file /opt/ct/news.env",
    );
    expect(targetJson).toContain("CloudWatchOutputConfig");
    expect(targetJson).not.toContain("CloudWatchLoggingInfo");
  });

  test("uses cheap dev-baseline data settings", () => {
    template.hasResourceProperties("AWS::RDS::DBInstance", {
      DBInstanceClass: "db.t4g.micro",
      AllocatedStorage: "20",
      Engine: "postgres",
      MultiAZ: false,
    });
  });
});
