# ──────────────────────────────────────────────────────────────────────────
# RDS PostgreSQL
# DB 접속 정보는 Secrets Manager에 자동으로 저장됩니다.
# ──────────────────────────────────────────────────────────────────────────

# RDS용 DB 서브넷 그룹 (Multi-AZ 배치를 위해 2개 AZ 필요)
resource "aws_db_subnet_group" "main" {
  name       = "${var.project}-db-subnet-group"
  subnet_ids = aws_subnet.db[*].id
  tags       = { Name = "${var.project}-db-subnet-group" }
}

# PostgreSQL 파라미터 그룹 (기본값 사용, 필요 시 커스텀)
resource "aws_db_parameter_group" "main" {
  name   = "${var.project}-pg15"
  family = "postgres15"
  tags   = { Name = "${var.project}-pg15" }
}

# RDS 인스턴스
resource "aws_db_instance" "main" {
  identifier     = "${var.project}-postgres"
  engine         = "postgres"
  engine_version = "15"

  instance_class    = var.db_instance_class
  allocated_storage = 20
  storage_type      = "gp2" # RDS Legacy Free Tier 기준: 20GB General Purpose SSD(gp2)
  storage_encrypted = true  # 저장 데이터 암호화 필수

  db_name  = var.db_name
  username = var.db_username
  password = var.db_password

  db_subnet_group_name   = aws_db_subnet_group.main.name
  vpc_security_group_ids = [aws_security_group.rds.id]
  parameter_group_name   = aws_db_parameter_group.main.name

  # 외부 EC2(VPC 외부)에서 접근 가능하도록 공인 DNS 엔드포인트 부여
  # 실제 접근 허용 여부는 Security Group(ext_ec2_eip)으로 제어
  publicly_accessible = true

  # 자동 백업 (1일 보관, 데모 최소화)
  backup_retention_period = 1
  backup_window           = "03:00-04:00"
  maintenance_window      = "Mon:04:00-Mon:05:00"

  # 데모: 삭제 보호 비활성화 (terraform destroy 정상 동작)
  deletion_protection = false

  # 데모: 최종 스냅샷 건너뜀 (snapshot already exists from prior destroy)
  skip_final_snapshot = true

  # 데모: 단일 AZ (운영 전환 시 true로 변경 권장)
  multi_az = false

  tags = { Name = "${var.project}-postgres" }
}

# DB 접속 정보를 Secrets Manager에 자동 저장
resource "aws_secretsmanager_secret" "db" {
  name                    = "${var.project}/prod/rds/master"
  description             = "AutoQA RDS PostgreSQL connection info"
  recovery_window_in_days = 0
  tags                    = { Name = "${var.project}-rds-secret" }
}

resource "aws_secretsmanager_secret_version" "db" {
  secret_id = aws_secretsmanager_secret.db.id

  # JSON 형식으로 저장 (앱에서 파싱 용이)
  secret_string = jsonencode({
    username = var.db_username
    password = var.db_password
    host     = aws_db_instance.main.address
    port     = aws_db_instance.main.port
    dbname   = var.db_name
    url      = "postgresql://${var.db_username}:${var.db_password}@${aws_db_instance.main.address}:${aws_db_instance.main.port}/${var.db_name}"
  })
}

# GCP AI API 키 저장 공간 (값은 GCP 콘솔에서 수동으로 업데이트)
resource "aws_secretsmanager_secret" "gcp_ai" {
  name                    = "${var.project}/prod/gcp/ai-api-key"
  description             = "GCP AI server API key (update value manually via GCP console)"
  recovery_window_in_days = 0
  tags                    = { Name = "${var.project}-gcp-ai-secret" }
}
