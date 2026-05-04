# ──────────────────────────────────────────────────────────────────────────
# ECR (Elastic Container Registry)
# 컨테이너 이미지 저장소 2개: playwright / ai GPU worker
#
# ※ backend / frontend는 외부 EC2에서 로컈 빌드 후 직접 docker run 사용 (ECR 미사용)
# Lifecycle: untagged 7일 삭제, 태그된 이미지는 10개까지 보관
# ──────────────────────────────────────────────────────────────────────────

locals {
  ecr_repos = ["playwright", "ai"]
}

resource "aws_ecr_repository" "main" {
  for_each = toset(local.ecr_repos)

  name                 = "${var.project}/${each.key}"
  image_tag_mutability = "MUTABLE" # same tag(latest)를 덮어쓸 수 있게

  # 이미지 push 시 자동 취약점 스캔
  image_scanning_configuration {
    scan_on_push = true
  }

  encryption_configuration {
    encryption_type = "AES256"
  }

  tags = { Name = "${var.project}-ecr-${each.key}" }
}

# Lifecycle 정책: 오래된 이미지 자동 삭제 (ECR 저장 비용 최소화)
resource "aws_ecr_lifecycle_policy" "main" {
  for_each   = aws_ecr_repository.main
  repository = each.value.name

  policy = jsonencode({
    rules = [
      {
        rulePriority = 1
        description  = "Keep latest 10 tagged images (sha- or v prefix)"
        selection = {
          tagStatus     = "tagged"
          tagPrefixList = ["sha-", "v"]
          countType     = "imageCountMoreThan"
          countNumber   = 10
        }
        action = { type = "expire" }
      },
      {
        rulePriority = 2
        description  = "Delete untagged images after 7 days"
        selection = {
          tagStatus   = "untagged"
          countType   = "sinceImagePushed"
          countUnit   = "days"
          countNumber = 7
        }
        action = { type = "expire" }
      }
    ]
  })
}
