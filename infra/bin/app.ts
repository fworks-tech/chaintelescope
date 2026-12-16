import * as cdk from "aws-cdk-lib";
import { buildEc2Demo } from "../lib/ec2-demo.js";
import { buildData } from "../lib/data.js";
import { buildNewsJob } from "../lib/jobs.js";
import { buildNetwork } from "../lib/network.js";
import { buildObservability } from "../lib/observability.js";

const app = new cdk.App();

const stack = new cdk.Stack(app, "Chaintelescope", {
  env: {
    account: process.env["CDK_DEFAULT_ACCOUNT"] ?? "123456789012",
    region: process.env["CDK_DEFAULT_REGION"] ?? "us-east-1",
  },
  description: "ChainTelescope API on EC2 + RDS (dev baseline)",
});

const network = buildNetwork(stack);
const data = buildData(stack, network);
// Single EC2 instance behind Caddy + SSM deploys — the production API host
// since the Dec 2026 cutover (#244 decommissioned the ECS/ALB stack).
const ec2Demo = buildEc2Demo(stack, network, data, {
  webOrigin: process.env["WEB_ORIGIN"] ?? "https://example.com",
  apiHostname: process.env["API_HOSTNAME"] ?? "api.chaintelescope.flabs.tech",
});
const jobs = buildNewsJob(stack, ec2Demo);
buildObservability(stack, data, jobs);
