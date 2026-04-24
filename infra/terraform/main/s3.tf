# ──────────────────────────────────────────────────────────────────────────
# S3 버킷
#
# autoqa-artifacts-{env}: 스크린샷, DOM JSON, 액션 JSON, 리포트, 로그
# Lifecycle: 30일→IA, 90일→Glacier, 180일 후 삭제 (비용 최적화 핵심)
# ──────────────────────────────────────────────────────────────────────────

resource "aws_s3_bucket" "artifacts" {
  bucket = "${var.project}-artifacts-${var.env}"

  # force_destroy = false : 데이터가 있어도 terraform destroy 시 삭제 거부 (안전)
  force_destroy = false

  tags = { Name = "${var.project}-artifacts" }
}

# 버전 관리 (실수로 덮어쓴 파일 복구 가능)
resource "aws_s3_bucket_versioning" "artifacts" {
  bucket = aws_s3_bucket.artifacts.id
  versioning_configuration {
    status = "Enabled"
  }
}

# 서버 측 암호화 (AES-256 기본)
resource "aws_s3_bucket_server_side_encryption_configuration" "artifacts" {
  bucket = aws_s3_bucket.artifacts.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

# 공개 접근 완전 차단
resource "aws_s3_bucket_public_access_block" "artifacts" {
  bucket = aws_s3_bucket.artifacts.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

# Lifecycle 규칙: 오래된 산출물 자동 티어 이동 및 삭제
resource "aws_s3_bucket_lifecycle_configuration" "artifacts" {
  bucket = aws_s3_bucket.artifacts.id

  # versioning 활성화 후 lifecycle 설정이 가능
  depends_on = [aws_s3_bucket_versioning.artifacts]

  rule {
    id     = "tiered-storage"
    status = "Enabled"

    filter {
      prefix = ""   # 버킷 전체 적용
    }

    # 30일 후: Standard → Standard-IA (저비용 스토리지, 접근 빈도 낮을 때)
    transition {
      days          = 30
      storage_class = "STANDARD_IA"
    }

    # 90일 후: IA → Glacier (장기 보관, 복구 수 시간 소요)
    transition {
      days          = 90
      storage_class = "GLACIER"
    }

    # 180일 후: 삭제
    expiration {
      days = 180
    }

    # 구버전 파일 30일 후 삭제 (버전 관리 비용 절감)
    noncurrent_version_expiration {
      noncurrent_days = 30
    }
  }
}
