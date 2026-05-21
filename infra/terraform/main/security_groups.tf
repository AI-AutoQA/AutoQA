# ──────────────────────────────────────────────────────────────────────────
# 보안 그룹 (Security Groups)
#
# sg-worker : ECS Playwright Worker 태스크
# sg-rds    : PostgreSQL RDS - Worker와 외부 EC2 IP에서만 접근
#
# ※ Redis는 외부 EC2 로컬 Docker로 운영 (ElastiCache 미사용)
#   Redis 접근 제어는 EC2 UFW 6379 허용 + 강한 Redis 비밀번호로 처리
# ──────────────────────────────────────────────────────────────────────────

# ── Playwright Worker (ECS Fargate) ───────────────────────────────────────
resource "aws_security_group" "worker" {
  name        = "${var.project}-sg-worker"
  description = "Playwright Worker ECS Tasks - outbound only, no inbound"
  vpc_id      = aws_vpc.main.id

  # 인바운드: 없음 (Worker는 SQS를 polling하는 방향으로만 통신)

  # 아웃바운드: 전체 허용 (SQS/S3/Secrets/RDS/Redis/대상URL 호출)
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
    description = "Allow all outbound traffic"
  }

  tags = { Name = "${var.project}-sg-worker" }
}

# ── RDS PostgreSQL ────────────────────────────────────────────────────────
resource "aws_security_group" "rds" {
  name        = "${var.project}-sg-rds"
  description = "PostgreSQL RDS - allow from ECS Worker and external EC2 only"
  vpc_id      = aws_vpc.main.id

  # Worker(ECS) → RDS
  ingress {
    from_port       = 5432
    to_port         = 5432
    protocol        = "tcp"
    security_groups = [aws_security_group.worker.id]
    description     = "ECS Worker inbound to RDS 5432"
  }

  # 외부 EC2 Backend → RDS (Elastic IP 화이트리스트)
  ingress {
    from_port   = 5432
    to_port     = 5432
    protocol    = "tcp"
    cidr_blocks = ["${var.ext_ec2_eip}/32"]
    description = "External EC2 Backend inbound to RDS 5432"
  }

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = { Name = "${var.project}-sg-rds" }
}


