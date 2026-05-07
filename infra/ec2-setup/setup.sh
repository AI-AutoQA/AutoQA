#!/usr/bin/env bash
# ============================================================
# AutoQA — 외부 EC2 초기 설정 스크립트 (Ubuntu 22.04 LTS)
#
# 사용법:
#   1) 로컬에서 파일 업로드
#      scp -i <key.pem> -r infra/ec2-setup ubuntu@<EC2_IP>:~/ec2-setup
#
#   2) EC2에 SSH 접속 후 실행
#      ssh -i <key.pem> ubuntu@<EC2_IP>
#      cd ~/ec2-setup && bash setup.sh
#
# 완료 후 'Step 5: AWS 자격증명 설정' 섹션의 안내를 따르세요.
# ============================================================
set -euo pipefail

# ── 변수 설정 ────────────────────────────────────────────────────────────────
DOMAIN="k14a101.p.ssafy.io"
AWS_REGION="ap-northeast-2"
SSL_CERT_DIR="/etc/letsencrypt/live/p.ssafy.io"   # Let's Encrypt 인증서 경로
# ─────────────────────────────────────────────────────────────────────────────

echo "========================================"
echo " AutoQA EC2 Setup — Ubuntu 22.04"
echo "========================================"

# ── Step 1: 시스템 패키지 업데이트 ─────────────────────────────────────────
echo "[1/8] 패키지 업데이트..."
sudo apt-get update -y
sudo apt-get upgrade -y
sudo apt-get install -y \
  curl wget unzip gnupg lsb-release ca-certificates \
  apt-transport-https software-properties-common

# ── Step 1-1: 서버 시간대 설정 ─────────────────────────────────────────────
echo "[1-1/8] 서버 시간대를 Asia/Seoul 로 설정..."
sudo timedatectl set-timezone Asia/Seoul
echo "  ✓ 서버 시간대: $(timedatectl show --property=Timezone --value)"

# ── Step 2: UFW (방화벽) 설정 ───────────────────────────────────────────────
echo "[2/8] UFW 방화벽 설정..."
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow 22/tcp comment 'SSH'
sudo ufw allow 80/tcp comment 'HTTP'
sudo ufw allow 443/tcp comment 'HTTPS'
sudo ufw allow 8443/tcp comment 'Jenkins via Nginx (SSL)'
sudo ufw allow 8081/tcp comment 'Redis Commander via Nginx (SSL)'
sudo ufw allow 8082/tcp comment 'Container Logs via Nginx (SSL)'
# Redis: NAT Gateway EIP에서만 허용 (terraform output nat_eip 값으로 교체)
# terraform apply 후 아래 IP를 실제 NAT EIP로 변경:
#   sudo ufw delete allow 6379/tcp
#   sudo ufw allow from <NAT_EIP> to any port 6379 comment 'ECS Worker via NAT GW'
sudo ufw allow 6379/tcp comment 'Redis - restrict to NAT EIP after terraform apply'
sudo ufw --force enable
sudo ufw status numbered

# ── Step 3: Docker CE 설치 ──────────────────────────────────────────────────
echo "[3/8] Docker CE 설치..."
if ! command -v docker &>/dev/null; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg \
    | sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg
  sudo chmod a+r /etc/apt/keyrings/docker.gpg

  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] \
    https://download.docker.com/linux/ubuntu $(lsb_release -cs) stable" \
    | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null

  sudo apt-get update -y
  sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-compose-plugin
fi

sudo systemctl enable docker
sudo systemctl start docker
sudo usermod -aG docker "$USER"
newgrp docker << 'NEWGRP_EOF'
echo "  ✓ docker 그룹 현재 세션 적용 완료"
NEWGRP_EOF
echo "Docker 버전: $(docker --version)"

# ── Step 4: Nginx 설치 + 인증서 경로 확인 ─────────────────────────────────
echo "[4/8] Nginx 설치 및 인증서 경로 확인..."
sudo apt-get install -y nginx
sudo systemctl enable nginx

# Let's Encrypt 인증서 존재 여부 확인
if [[ -f "${SSL_CERT_DIR}/fullchain.pem" && -f "${SSL_CERT_DIR}/privkey.pem" ]]; then
  echo "  ✓ Let's Encrypt 인증서 확인: ${SSL_CERT_DIR}"
else
  echo "  ⚠ 인증서가 ${SSL_CERT_DIR}에 없습니다."
  echo "    certbot이 설치되어 있다면: sudo certbot certonly --standalone -d ${DOMAIN}"
  echo "    단계 ⑧ Nginx 설정 전에 인증서를 먼저 발급하세요."
fi

# ── Step 5: AWS CLI v2 설치 ──────────────────────────────────────────────────
echo "[5/8] AWS CLI v2 설치..."
if ! command -v aws &>/dev/null; then
  curl -fsSL "https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip" -o /tmp/awscliv2.zip
  unzip -q /tmp/awscliv2.zip -d /tmp/
  sudo /tmp/aws/install
  rm -rf /tmp/awscliv2.zip /tmp/aws
fi
echo "AWS CLI 버전: $(aws --version)"

# ── Step 6: CloudWatch Agent 설치 ────────────────────────────────────────────
echo "[6/8] CloudWatch Agent 설치..."
CW_DEB="amazon-cloudwatch-agent.deb"
curl -fsSL "https://s3.amazonaws.com/amazoncloudwatch-agent/ubuntu/amd64/latest/${CW_DEB}" \
  -o "/tmp/${CW_DEB}"
sudo dpkg -i "/tmp/${CW_DEB}" || sudo apt-get install -f -y
rm "/tmp/${CW_DEB}"

sudo mkdir -p /opt/aws/amazon-cloudwatch-agent/etc
sudo tee /opt/aws/amazon-cloudwatch-agent/etc/common-config.toml > /dev/null <<EOF
[credentials]
shared_credential_profile = "autoqa-app"
shared_credential_file = "/home/${USER}/.aws/credentials"
EOF

# ── Step 7: 디렉토리 구조 생성 ───────────────────────────────────────────────
echo "[7/8] 디렉토리 구조 생성..."
# ~/ec2-setup/jenkins-home — Jenkins 컨테이너 볼륨 마운트
mkdir -p "$HOME/ec2-setup/jenkins-home"
mkdir -p "$HOME/ec2-setup/dozzle"

# ── Step 8: Nginx 설정 배포 ──────────────────────────────────────────────────
echo "[8/8] Nginx 설정 복사..."
sudo cp nginx.conf /etc/nginx/sites-available/autoqa
sudo ln -sf /etc/nginx/sites-available/autoqa /etc/nginx/sites-enabled/autoqa
sudo rm -f /etc/nginx/sites-enabled/default

# 인증서가 있으면 nginx 설정 활성화
if [[ -f "${SSL_CERT_DIR}/fullchain.pem" && -f "${SSL_CERT_DIR}/privkey.pem" ]]; then
  sudo nginx -t && sudo systemctl reload nginx
  echo "  ✓ Nginx 설정 적용 완료"
else
  echo "  ⚠ 인증서 미배치 — nginx 시작을 스킵합니다."
  echo "    ssl/ 폴더에 fullchain.pem / privkey.pem 복사 후 재실행:"
  echo "    sudo nginx -t && sudo systemctl reload nginx"
fi

echo ""
echo "========================================"
echo " 설치 완료! 다음 단계를 수행하세요:"
echo "========================================"
echo ""
echo "■ AWS 자격증명 설정 (terraform output 값 사용)"
echo "  # Backend + CloudWatch Agent 용 (ec2-app)"
echo "  aws configure --profile autoqa-app"
echo "    Access Key ID    : [terraform output ec2_app_access_key_id]"
echo "    Secret Access Key: [terraform output -raw ec2_app_secret_access_key]"
echo "    Region           : ${AWS_REGION}"
echo "    Output format    : json"
echo ""
echo "  # Jenkins CI/CD 용 (ec2-jenkins)"
echo "  aws configure --profile autoqa-jenkins"
echo "    Access Key ID    : [terraform output ec2_jenkins_access_key_id]"
echo "    Secret Access Key: [terraform output -raw ec2_jenkins_secret_access_key]"
echo ""
echo "■ SSL 인증서 상태"
echo "  Let's Encrypt 인증서 경로: ${SSL_CERT_DIR}"
echo "  확인: sudo ls ${SSL_CERT_DIR}/"
echo "  인증서가 없다면: sudo certbot certonly --standalone -d ${DOMAIN}"
echo ""
echo "■ CloudWatch Agent 시작"
echo "  # CloudWatch Agent는 /home/\$USER/.aws/credentials 의 autoqa-app profile을 사용합니다."
echo "  sudo /opt/aws/amazon-cloudwatch-agent/bin/amazon-cloudwatch-agent-ctl \\"
echo "    -a fetch-config -m ec2 -s \\"
echo "    -c file:/home/\$USER/ec2-setup/cloudwatch-agent.json"
echo ""
echo "■ 컨테이너 실행"
echo "  cd ~/ec2-setup && bash init-log-viewer-users.sh"
echo "  cd ~/ec2-setup && docker compose up -d redis redis-commander jenkins"
echo "  cd ~/ec2-setup && docker compose up -d log-viewer"
echo "  # .env 변경 후 backend 런타임 환경변수 반영"
echo "  cd ~/ec2-setup && docker compose up -d --force-recreate --no-deps backend"
echo ""
echo "■ 설치 상태 점검"
echo "  cd ~/ec2-setup && bash check-status.sh"
