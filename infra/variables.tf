variable "aws_region" {
  description = "Primary AWS region for the S3 site bucket and supporting resources."
  type        = string
  default     = "us-east-1"
}

variable "domain_name" {
  description = "Apex domain for the site, e.g. example.com"
  type        = string
}

variable "route53_zone_id" {
  description = <<-EOT
    ID of the Route 53 hosted zone for the apex domain. The zone must already
    exist — Terraform will add records to it but will not create it. Look it up
    with: aws route53 list-hosted-zones-by-name --dns-name <domain> --profile lookout
  EOT
  type        = string
}

variable "github_repo" {
  description = "GitHub repository in 'owner/name' form. github_subject_prefix must name the same one."
  type        = string

  validation {
    condition     = can(regex("^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$", var.github_repo))
    error_message = "github_repo must be in the form 'owner/name'."
  }
}

variable "github_subject_prefix" {
  description = <<-EOT
    The exact prefix GitHub puts in this repo's OIDC `sub`, without the trailing
    ":environment:production". Read it, never build it from the repo name:
      gh api repos/<owner>/<name>/actions/oidc/customization/sub --jq .sub_claim_prefix
    This repo is on immutable subject claims, so the prefix carries numeric owner
    and repo IDs (repo:<owner>@<id>/<name>@<id>). The name-only form is refused:
    GitHub no longer sends it here, so a role trusting it can never be assumed.
  EOT
  type        = string

  # Spelled-out character sets rather than "anything but a separator", so `*`
  # and `?` can't get through and turn an identity into a pattern.
  validation {
    condition     = can(regex("^repo:[A-Za-z0-9-]+@[0-9]+/[A-Za-z0-9._-]+@[0-9]+$", var.github_subject_prefix))
    error_message = "github_subject_prefix must look exactly like 'repo:<owner>@<owner_id>/<name>@<repo_id>': no wildcards, no ':environment:' suffix."
  }

  validation {
    condition     = replace(trimprefix(var.github_subject_prefix, "repo:"), "/@[0-9]+/", "") == var.github_repo
    error_message = "github_subject_prefix names a different repository than github_repo. Read it again with gh api after a rename or transfer."
  }
}

variable "bootstrap_slug" {
  description = <<-EOT
    Project slug used by the cross-project bootstrap when creating the OIDC
    deploy role. The lookup in oidc.tf reads `data "aws_iam_role" "github_deploy"
    { name = "$${var.bootstrap_slug}-deploy" }`, so this MUST match the slug
    the bootstrap was run with (the `project` field in
    <slug>/bootstrap.tfvars in the infra-secrets repo). Mismatch
    surfaces as a plan-time "role not found" error.
  EOT
  type        = string
  default     = "lookout"
}

variable "site_url" {
  description = "Public URL of the site. Defaults to https://<domain_name>."
  type        = string
  default     = ""
}

variable "waf_rate_limit_per_ip" {
  description = "WAF rate-limit threshold: requests per IP per 5-minute rolling window. AWS minimum is 100."
  type        = number
  default     = 1000
  validation {
    condition     = var.waf_rate_limit_per_ip >= 100
    error_message = "AWS WAF rate-based rule minimum is 100 per 5-minute window."
  }
}

variable "budget_monthly_usd" {
  description = "Monthly AWS spend ceiling in USD. Forecasted + actual notifications fire SNS at 50% / 100% / forecasted 100%. Set to 0 to skip budget creation entirely (NOT recommended for prod)."
  type        = number
  default     = 25
}

variable "budget_alert_email" {
  description = "Email address that receives SNS budget + alarm notifications. Leave empty to skip the SNS subscription (alarms still fire visibly in the console but nobody is paged)."
  type        = string
  default     = ""
}


variable "supabase_url" {
  description = <<-EOT
    Supabase project URL the frontend build targets, e.g.
    https://<ref>.supabase.co. Surfaced as a GitHub variable so the deploy
    workflow can bake it in as PUBLIC_SUPABASE_URL.

    The Supabase *publishable key* is deliberately NOT a Terraform variable:
    it would land in remote state for no benefit. Set it directly as a GitHub
    Actions variable instead.
  EOT
  type        = string
}
