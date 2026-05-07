# ──────────────────────────────────────────────────────────────────────────
# VPC, 서브넷, 게이트웨이, 라우팅 테이블
#
# 구조:
#   Public  Subnet (2AZ) ← ECS Playwright/AI Worker, 인터넷 진입점
#   Private Subnet (2AZ) ← 예비 격리 서브넷 (기본 인터넷 경로 없음)
#   DB      Subnet (2AZ) ← RDS public endpoint, SG에서 외부 EC2 EIP만 허용
# ──────────────────────────────────────────────────────────────────────────

locals {
  # 사용할 2개의 가용영역 (AZ) - a, c 조합 권장
  azs = ["${var.aws_region}a", "${var.aws_region}c"]
}

# ── VPC ───────────────────────────────────────────────────────────────────
resource "aws_vpc" "main" {
  cidr_block           = var.vpc_cidr
  enable_dns_support   = true # EC2 내부에서 도메인 이름으로 통신
  enable_dns_hostnames = true # RDS 엔드포인트 등 DNS 이름 사용

  tags = { Name = "${var.project}-vpc" }
}

# ── 서브넷 ────────────────────────────────────────────────────────────────
# Public: 10.0.1.0/24, 10.0.2.0/24 (ECS Worker)
resource "aws_subnet" "public" {
  count             = 2
  vpc_id            = aws_vpc.main.id
  cidr_block        = cidrsubnet(var.vpc_cidr, 8, count.index + 1)
  availability_zone = local.azs[count.index]

  # NAT Gateway 비용 제거를 위해 ECS/AI worker가 직접 public IP로 outbound 통신
  map_public_ip_on_launch = true

  tags = { Name = "${var.project}-public-${count.index + 1}" }
}

# Private: 10.0.11.0/24, 10.0.12.0/24 (reserved/isolated)
resource "aws_subnet" "private" {
  count             = 2
  vpc_id            = aws_vpc.main.id
  cidr_block        = cidrsubnet(var.vpc_cidr, 8, count.index + 11)
  availability_zone = local.azs[count.index]

  tags = { Name = "${var.project}-private-${count.index + 1}" }
}

# DB: 10.0.21.0/24, 10.0.22.0/24 (RDS)
resource "aws_subnet" "db" {
  count             = 2
  vpc_id            = aws_vpc.main.id
  cidr_block        = cidrsubnet(var.vpc_cidr, 8, count.index + 21)
  availability_zone = local.azs[count.index]

  tags = { Name = "${var.project}-db-${count.index + 1}" }
}

# ── Internet Gateway (VPC → 인터넷) ───────────────────────────────────────
resource "aws_internet_gateway" "main" {
  vpc_id = aws_vpc.main.id
  tags   = { Name = "${var.project}-igw" }
}

# ── 라우팅 테이블 ─────────────────────────────────────────────────────────
# Public: 인터넷 직접 연결
resource "aws_route_table" "public" {
  vpc_id = aws_vpc.main.id

  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.main.id
  }

  tags = { Name = "${var.project}-rt-public" }
}

resource "aws_route_table_association" "public" {
  count          = 2
  subnet_id      = aws_subnet.public[count.index].id
  route_table_id = aws_route_table.public.id
}

# Private: 기본 인터넷 경로 없음 (현재 ECS worker는 public subnet에서 직접 outbound)
resource "aws_route_table" "private" {
  vpc_id = aws_vpc.main.id

  tags = { Name = "${var.project}-rt-private" }
}

resource "aws_route_table_association" "private" {
  count          = 2
  subnet_id      = aws_subnet.private[count.index].id
  route_table_id = aws_route_table.private.id
}

# DB: RDS public endpoint용 IGW 경로.
# 실제 접근 허용 범위는 aws_security_group.rds의 ext_ec2_eip/32로 제한한다.
resource "aws_route_table" "db" {
  vpc_id = aws_vpc.main.id

  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.main.id
  }

  tags = { Name = "${var.project}-rt-db" }
}

resource "aws_route_table_association" "db" {
  count          = 2
  subnet_id      = aws_subnet.db[count.index].id
  route_table_id = aws_route_table.db.id
}
