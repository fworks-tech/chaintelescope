import * as cdk from "aws-cdk-lib";
import { buildApi } from "../lib/api.js";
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
  description: "ChainTelescope API on Fargate + RDS (dev baseline)",
});

const network = buildNetwork(stack);
const data = buildData(stack, network);
const api = buildApi(stack, network, data, {
  webOrigin: process.env["WEB_ORIGIN"] ?? "https://example.com",
  ...(process.env["API_CERTIFICATE_ARN"] === undefined
    ? {}
    : { certificateArn: process.env["API_CERTIFICATE_ARN"] }),
});
const jobs = buildNewsJob(stack, network, data, api.cluster);
// Additive demo instance (single-user cost cut); ECS stays live until an
// explicit DNS cutover — see infra/README.md "EC2 demo migration".
buildEc2Demo(stack, network, data, {
  webOrigin: process.env["WEB_ORIGIN"] ?? "https://example.com",
  apiHostname: process.env["API_HOSTNAME"] ?? "api.chaintelescope.flabs.tech",
});
buildObservability(stack, api, data, jobs);
