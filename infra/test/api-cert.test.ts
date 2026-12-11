import * as cdk from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { beforeAll, describe, expect, test } from "vitest";
import { buildApi } from "../lib/api.js";
import { buildData } from "../lib/data.js";
import { buildNetwork } from "../lib/network.js";

const CERT_ARN =
  "arn:aws:acm:us-east-1:123456789012:certificate/00000000-0000-0000-0000-000000000000";

let certTemplate: Template;
let plainTemplate: Template;

function synth(certificateArn: string | undefined): Template {
  const app = new cdk.App();
  const stack = new cdk.Stack(app, "Test", {
    env: { account: "123456789012", region: "us-east-1" },
  });
  const network = buildNetwork(stack);
  const data = buildData(stack, network);
  buildApi(stack, network, data, {
    webOrigin: "https://app.example.com",
    ...(certificateArn === undefined ? {} : { certificateArn }),
  });
  return Template.fromStack(stack);
}

beforeAll(() => {
  certTemplate = synth(CERT_ARN);
  plainTemplate = synth(undefined);
}, 60_000);

describe("api ALB listener", () => {
  test("serves HTTPS with the given certificate and redirects HTTP when set", () => {
    certTemplate.hasResourceProperties("AWS::ElasticLoadBalancingV2::Listener", {
      Protocol: "HTTPS",
      Certificates: [{ CertificateArn: CERT_ARN }],
    });
    certTemplate.hasResourceProperties("AWS::ElasticLoadBalancingV2::Listener", {
      Protocol: "HTTP",
      DefaultActions: [{ Type: "redirect", RedirectConfig: { Protocol: "HTTPS" } }],
    });
  });

  test("stays HTTP-only without a certificate", () => {
    plainTemplate.resourceCountIs("AWS::ElasticLoadBalancingV2::Listener", 1);
    plainTemplate.hasResourceProperties("AWS::ElasticLoadBalancingV2::Listener", {
      Protocol: "HTTP",
    });
    expect(() =>
      certTemplate.hasResourceProperties("AWS::ElasticLoadBalancingV2::Listener", {
        Protocol: "HTTPS",
      }),
    ).not.toThrow();
  });
});
