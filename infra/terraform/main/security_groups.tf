# ──────────────────────────────────────────────────────────────────────────
# 보안 그룹 (Security Groups)
#
# sg-worker : ECS Playwright Worker 태스크
# sg-rds    : PostgreSQL RDS - Worker와 외부 EC2 IP에서만 접근
# sg-redis  : ElastiCache Redis - Worker와 외부 EC2 IP에서만 접근
# ──────────────────────────────────────────────────────────────────────────

# ── Playwright Worker (ECS Fargate) ───────────────────────────────────────
resource "aws_security_group" "worker" {
  name        = "${var.project}-sg-worker"
  description = "Playwright Worker ECS Tasks - 외부 호출 가능, 인바운드 없음"
  vpc_id      = aws_vpc.main.id

  # 인바운드: 없음 (Worker는 SQS를 polling하는 방향으로만 통신)

  # 아웃바운드: 전체 허용 (SQS/S3/Secrets/RDS/Redis/대상URL 호출)
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
    description = "모든 아웃바운드 허용"
  }

  tags = { Name = "${var.project}-sg-worker" }
}

# ── RDS PostgreSQL ────────────────────────────────────────────────────────
resource "aws_security_group" "rds" {
  name        = "${var.project}-sg-rds"
  description = "PostgreSQL RDS - Worker 및 외부 EC2 Backend에서만 접근"
  vpc_id      = aws_vpc.main.id

  # Worker(ECS) → RDS
  ingress {
    from_port       = 5432
    to_port         = 5432
    protocol        = "tcp"
    security_groups = [aws_security_group.worker.id]
    description     = "ECS Worker → RDS"
  }

  # 외부 EC2 Backend → RDS (Elastic IP 화이트리스트)
  ingress {
    from_port   = 5432
    to_port     = 5432
    protocol    = "tcp"
    cidr_blocks = ["${var.ext_ec2_eip}/32"]
    description = "외부 EC2 Backend → RDS"
  }

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = { Name = "${var.project}-sg-rds" }
}

# ── ElastiCache Redis ─────────────────────────────────────────────────────
resource "aws_security_group" "redis" {
  name        = "${var.project}-sg-redis"
  description = "ElastiCache Redis - Worker 및 외부 EC2 Backend에서만 접근"
  vpc_id      = aws_vpc.main.id

  # Worker(ECS) → Redis
  ingress {
    from_port       = 6379
    to_port         = 6379
    protocol        = "tcp"
    security_groups = [aws_security_group.worker.id]
    description     = "ECS Worker → Redis"
  }

  # 외부 EC2 Backend → Redis
  ingress {
    from_port   = 6379
    to_port     = 6379
    protocol    = "tcp"
    cidr_blocks = ["${var.ext_ec2_eip}/32"]
    description = "외부 EC2 Backend → Redis"
  }

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = { Name = "${var.project}-sg-redis" }
}
