# ──────────────────────────────────────────────────────────────────────────
# ElastiCache Redis
# 실시간 실행 상태, 진행률 스트리밍, 단기 캐시 용도
# TLS + AUTH 토큰 강제 (보안)
# ──────────────────────────────────────────────────────────────────────────

# Redis AUTH 토큰 자동 생성 (특수문자 없이 32자, Redis AUTH 토큰 요구사항)
resource "random_password" "redis" {
  length  = 32
  special = false
}

# Redis용 서브넷 그룹
resource "aws_elasticache_subnet_group" "main" {
  name       = "${var.project}-redis-subnet-group"
  subnet_ids = aws_subnet.db[*].id
  tags       = { Name = "${var.project}-redis-subnet-group" }
}

# ElastiCache Redis (단일 노드, 데모용)
resource "aws_elasticache_replication_group" "main" {
  replication_group_id = "${var.project}-redis"
  description          = "AutoQA 실시간 상태/로그 캐시"

  engine         = "redis"
  engine_version = "7.1"
  node_type      = var.redis_node_type
  # 단일 노드 (num_cache_clusters = 1, 복제본 없음)
  num_cache_clusters = 1

  port               = 6379
  subnet_group_name  = aws_elasticache_subnet_group.main.name
  security_group_ids = [aws_security_group.redis.id]

  # 보안 설정
  auth_token                 = random_password.redis.result
  transit_encryption_enabled = true   # TLS 필수 (AUTH 사용 시 TLS도 필요)
  at_rest_encryption_enabled = true   # 디스크 암호화

  # 간단한 스냅샷 (1일)
  snapshot_retention_limit = 1
  snapshot_window          = "04:00-05:00"

  tags = { Name = "${var.project}-redis" }
}

# Redis 접속 정보를 Secrets Manager에 저장
resource "aws_secretsmanager_secret" "redis" {
  name                    = "${var.project}/prod/redis/auth"
  description             = "AutoQA ElastiCache Redis 접속 정보"
  recovery_window_in_days = 7
  tags                    = { Name = "${var.project}-redis-secret" }
}

resource "aws_secretsmanager_secret_version" "redis" {
  secret_id = aws_secretsmanager_secret.redis.id

  secret_string = jsonencode({
    host  = aws_elasticache_replication_group.main.primary_endpoint_address
    port  = 6379
    token = random_password.redis.result
    tls   = true
  })
}
