# ──────────────────────────────────────────────────────────────────────────
# ElastiCache Redis — 제거됨
#
# 이유: ElastiCache는 VPC 전용 서비스로 publicly_accessible 옵션이 없습니다.
# 외부 EC2 Backend(SSAFY)가 Redis를 pub/sub으로 사용해야 하여
# EC2 Docker Redis로 대체합니다.
#
# 구성:
#   - EC2 Docker Redis: Backend는 localhost:6379 접속
#   - ECS Worker: public subnet/public IP → EC2 공인 IP:6379 접속
#   - EC2 UFW: 6379/tcp 허용 + Redis requirepass/ACL로 인증 강제
# ──────────────────────────────────────────────────────────────────────────
