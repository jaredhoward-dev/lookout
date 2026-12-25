# ----------------------------------------------------------------------------
# GitHub OIDC deploy role — bootstrap-aware
#
# The OIDC provider AND the deploy role are owned by the cross-project
# bootstrap (~/github/templates/scripts/new-project-account.sh). This file
# just LOOKS UP the role and attaches this project's per-resource deploy
# policy to it.
#
# Why not create the role here:
#   - One OIDC provider per AWS account is the AWS hard limit; two
#     projects in the same account would collide.
#   - The role's trust policy lives in the bootstrap — it pins `:sub` to
#     `<github_subject_prefix>:environment:production`, gated by the GitHub
#     environment's required-reviewer wall. This file can't override that
#     scope, which is the point: every project in the org gets the same
#     reviewer-gated deploy surface. It can refuse a trust that is wrong,
#     and does (the postcondition below).
#
# Pre-condition: the bootstrap must have been run for this project (see
# infra/README.md "Bootstrap workflow"). A stale `var.bootstrap_slug`
# (default `lookout`) makes the lookup fail at plan time with a clear
# "role not found" error.
# ----------------------------------------------------------------------------

locals {
  deploy_subject = "${var.github_subject_prefix}:environment:production"
}

data "aws_iam_role" "github_deploy" {
  name = "${var.bootstrap_slug}-deploy"

  # A trust naming a subject GitHub doesn't send is otherwise invisible: the
  # role exists, the plan is clean, and the first deploy fails with "Not
  # authorized to perform sts:AssumeRoleWithWebIdentity", naming neither
  # subject. So compare the live trust here, exactly: every Allow statement
  # must pin this one subject and audience under StringEquals.
  # (IAM collapses one-element lists to strings, hence the flatten([...]).)
  lifecycle {
    postcondition {
      condition = anytrue([
        for s in flatten([try(jsondecode(self.assume_role_policy).Statement, [])]) : try(s.Effect, "") == "Allow"
        ]) && alltrue([
        for s in flatten([try(jsondecode(self.assume_role_policy).Statement, [])]) :
        try(s.Effect, "") != "Allow" || (
          toset(flatten([try(s.Action, [])])) == toset(["sts:AssumeRoleWithWebIdentity"]) &&
          toset(flatten([try(s.Condition.StringEquals["token.actions.githubusercontent.com:sub"], [])])) == toset([local.deploy_subject]) &&
          toset(flatten([try(s.Condition.StringEquals["token.actions.githubusercontent.com:aud"], [])])) == toset(["sts.amazonaws.com"])
        )
      ])
      error_message = "The deploy role's trust policy must allow only sts:AssumeRoleWithWebIdentity, with StringEquals sub = ${local.deploy_subject} and aud = sts.amazonaws.com. Fix it in the bootstrap stack that owns the role (infra/README.md, Deploy role trust)."
    }
  }
}

# ----------------------------------------------------------------------------
# Project-specific deploy permissions, attached to the bootstrap role.
# Scope every action to a specific ARN; no `s3:*` / `iam:*` wildcards.
# ----------------------------------------------------------------------------

data "aws_iam_policy_document" "github_deploy" {
  # `aws s3 sync` from local files lists, puts and deletes; it never reads an
  # object.
  statement {
    sid = "FrontendBucketWrite"
    actions = [
      "s3:PutObject",
      "s3:DeleteObject",
    ]
    resources = ["${aws_s3_bucket.frontend.arn}/*"]
  }

  statement {
    sid       = "FrontendBucketList"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.frontend.arn]
  }

  # GetInvalidation is what `aws cloudfront wait invalidation-completed` polls.
  statement {
    sid = "CloudFrontInvalidation"
    actions = [
      "cloudfront:CreateInvalidation",
      "cloudfront:GetInvalidation",
    ]
    resources = [aws_cloudfront_distribution.frontend.arn]
  }
}

resource "aws_iam_policy" "github_deploy" {
  name   = "${local.project}-github-deploy"
  policy = data.aws_iam_policy_document.github_deploy.json
}

resource "aws_iam_role_policy_attachment" "github_deploy" {
  role       = data.aws_iam_role.github_deploy.name
  policy_arn = aws_iam_policy.github_deploy.arn
}
