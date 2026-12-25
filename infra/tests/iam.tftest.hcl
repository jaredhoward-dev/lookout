# Plan-only tests of the deploy role: the subject input's validation, the check
# on the live trust policy, and what the role may do. Every provider is mocked,
# so no AWS account or profile is involved.
#
#   terraform -chdir=infra test
#
# A mocked aws_iam_policy_document renders a fixed JSON, so assertions read its
# `statement` inputs, never its `json`.

mock_provider "aws" {
  mock_data "aws_iam_policy_document" {
    defaults = {
      json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}"
    }
  }
  # The trust as IAM returns it, single values collapsed to strings.
  mock_data "aws_iam_role" {
    defaults = {
      arn                = "arn:aws:iam::000000000000:role/lookout-deploy"
      assume_role_policy = "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Effect\":\"Allow\",\"Principal\":{\"Federated\":\"arn:aws:iam::000000000000:oidc-provider/token.actions.githubusercontent.com\"},\"Action\":\"sts:AssumeRoleWithWebIdentity\",\"Condition\":{\"StringEquals\":{\"token.actions.githubusercontent.com:aud\":\"sts.amazonaws.com\",\"token.actions.githubusercontent.com:sub\":\"repo:example-org@111/lookout@222:environment:production\"}}}]}"
    }
  }
}

mock_provider "aws" {
  alias = "us_east_1"
}

override_resource {
  target          = aws_acm_certificate.frontend
  override_during = plan
  values = {
    arn = "arn:aws:acm:us-east-1:000000000000:certificate/00000000-0000-0000-0000-000000000000"
    domain_validation_options = [{
      domain_name           = "lookout.example.com"
      resource_record_name  = "_0123abcd.lookout.example.com."
      resource_record_type  = "CNAME"
      resource_record_value = "_4567efab.acm-validations.aws."
    }]
  }
}

override_resource {
  target          = aws_acm_certificate_validation.frontend
  override_during = plan
  values = {
    certificate_arn = "arn:aws:acm:us-east-1:000000000000:certificate/00000000-0000-0000-0000-000000000000"
  }
}

override_resource {
  target          = aws_wafv2_web_acl.frontend
  override_during = plan
  values = {
    arn = "arn:aws:wafv2:us-east-1:000000000000:global/webacl/lookout-frontend-acl/00000000-0000-0000-0000-000000000000"
  }
}

override_resource {
  target          = aws_cloudfront_distribution.frontend
  override_during = plan
  values = {
    arn = "arn:aws:cloudfront::000000000000:distribution/E000000000000"
  }
}

override_resource {
  target          = aws_s3_bucket.frontend
  override_during = plan
  values = {
    arn = "arn:aws:s3:::lookout-frontend"
  }
}

variables {
  domain_name           = "lookout.example.com"
  route53_zone_id       = "Z0000000000000000000"
  github_repo           = "example-org/lookout"
  github_subject_prefix = "repo:example-org@111/lookout@222"
  supabase_url          = "https://example.supabase.co"
}

run "exact_trust_is_accepted" {
  command = plan

  assert {
    condition     = local.deploy_subject == "repo:example-org@111/lookout@222:environment:production"
    error_message = "The deploy subject must be the prefix plus the production environment."
  }
}

run "deploy_role_permissions" {
  command = plan

  assert {
    condition = toset(flatten([for s in data.aws_iam_policy_document.github_deploy.statement : s.actions])) == toset([
      "s3:PutObject",
      "s3:DeleteObject",
      "s3:ListBucket",
      "cloudfront:CreateInvalidation",
      "cloudfront:GetInvalidation",
    ])
    error_message = "The deploy role must have exactly the actions deploy-web.yml uses, GetInvalidation (the wait step) included."
  }

  assert {
    condition = toset(flatten([for s in data.aws_iam_policy_document.github_deploy.statement : s.resources])) == toset([
      "arn:aws:s3:::lookout-frontend",
      "arn:aws:s3:::lookout-frontend/*",
      "arn:aws:cloudfront::000000000000:distribution/E000000000000",
    ])
    error_message = "Every deploy permission must be scoped to this stack's bucket or distribution."
  }
}

# --- The input -------------------------------------------------------------

run "name_only_prefix_is_refused" {
  command = plan
  variables {
    github_subject_prefix = "repo:example-org/lookout"
  }
  expect_failures = [var.github_subject_prefix]
}

run "wildcard_prefix_is_refused" {
  command = plan
  variables {
    github_subject_prefix = "repo:example-org@111/*"
  }
  expect_failures = [var.github_subject_prefix]
}

run "prefix_with_environment_is_refused" {
  command = plan
  variables {
    github_subject_prefix = "repo:example-org@111/lookout@222:environment:production"
  }
  expect_failures = [var.github_subject_prefix]
}

run "prefix_of_another_repo_is_refused" {
  command = plan
  variables {
    github_subject_prefix = "repo:old-owner@333/old-name@222"
  }
  expect_failures = [var.github_subject_prefix]
}

# --- The live trust policy -------------------------------------------------

run "trust_on_the_name_only_subject_is_refused" {
  command = plan
  override_data {
    target = data.aws_iam_role.github_deploy
    values = {
      assume_role_policy = "{\"Statement\":[{\"Effect\":\"Allow\",\"Action\":\"sts:AssumeRoleWithWebIdentity\",\"Condition\":{\"StringEquals\":{\"token.actions.githubusercontent.com:aud\":\"sts.amazonaws.com\",\"token.actions.githubusercontent.com:sub\":\"repo:example-org/lookout:environment:production\"}}}]}"
    }
  }
  expect_failures = [data.aws_iam_role.github_deploy]
}

run "trust_under_stringlike_is_refused" {
  command = plan
  override_data {
    target = data.aws_iam_role.github_deploy
    values = {
      assume_role_policy = "{\"Statement\":[{\"Effect\":\"Allow\",\"Action\":\"sts:AssumeRoleWithWebIdentity\",\"Condition\":{\"StringEquals\":{\"token.actions.githubusercontent.com:aud\":\"sts.amazonaws.com\"},\"StringLike\":{\"token.actions.githubusercontent.com:sub\":\"repo:example-org@111/lookout@222:environment:production\"}}}]}"
    }
  }
  expect_failures = [data.aws_iam_role.github_deploy]
}

run "trust_without_an_audience_is_refused" {
  command = plan
  override_data {
    target = data.aws_iam_role.github_deploy
    values = {
      assume_role_policy = "{\"Statement\":[{\"Effect\":\"Allow\",\"Action\":\"sts:AssumeRoleWithWebIdentity\",\"Condition\":{\"StringEquals\":{\"token.actions.githubusercontent.com:sub\":\"repo:example-org@111/lookout@222:environment:production\"}}}]}"
    }
  }
  expect_failures = [data.aws_iam_role.github_deploy]
}

run "second_subject_is_refused" {
  command = plan
  override_data {
    target = data.aws_iam_role.github_deploy
    values = {
      assume_role_policy = "{\"Statement\":[{\"Effect\":\"Allow\",\"Action\":\"sts:AssumeRoleWithWebIdentity\",\"Condition\":{\"StringEquals\":{\"token.actions.githubusercontent.com:aud\":\"sts.amazonaws.com\",\"token.actions.githubusercontent.com:sub\":[\"repo:example-org@111/lookout@222:environment:production\",\"repo:example-org@111/lookout@222:ref:refs/heads/main\"]}}}]}"
    }
  }
  expect_failures = [data.aws_iam_role.github_deploy]
}
