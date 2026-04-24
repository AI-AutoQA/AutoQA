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

# ── 변수 설정 (terraform output 값으로 채워주세요) ────────────────────────
DOMAIN="autoqa.example.com"          # 실제 도메인으로 변경
ADMIN_IP="0.0.0.0/0"                 # Jenkins 접근 허용 IP (관리자 IP, 예: 1.2.3.4/32)
AWS_REGION="ap-northeast-2"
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

# ── Step 2: UFW (방화벽) 설정 ───────────────────────────────────────────────
echo "[2/8] UFW 방화벽 설정..."
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow 22/tcp comment 'SSH'
sudo ufw allow 80/tcp comment 'HTTP'
sudo ufw allow 443/tcp comment 'HTTPS'
# Jenkins — 관리자 IP에서만 허용 (아래 줄의 0.0.0.0/0 을 실제 IP로 변경 권장)
if [[ "$ADMIN_IP" == "0.0.0.0/0" ]]; then
  sudo ufw allow 8443/tcp comment 'Jenkins (전체 허용 — Nginx로 IP 제한)'
else
  sudo ufw allow from "${ADMIN_IP}" to any port 8443 comment 'Jenkins (관리자 IP)'
fi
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
echo "Docker 버전: $(docker --version)"

# ── Step 4: Nginx + Certbot 설치 ────────────────────────────────────────────
echo "[4/8] Nginx + Certbot 설치..."
sudo apt-get install -y nginx
sudo systemctl enable nginx

sudo apt-get install -y snapd
sudo snap install core && sudo snap refresh core
sudo snap install --classic certbot
sudo ln -sf /snap/bin/certbot /usr/bin/certbot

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

# ── Step 7: 디렉토리 구조 생성 ───────────────────────────────────────────────
echo "[7/8] 디렉토리 구조 생성..."
sudo mkdir -p /opt/autoqa/{backend,jenkins-home}
sudo mkdir -p /var/www/autoqa-frontend
sudo chown -R "$USER":"$USER" /opt/autoqa
sudo chmod 755 /var/www/autoqa-frontend

# ── Step 8: Nginx 설정 배포 ──────────────────────────────────────────────────
echo "[8/8] Nginx 설정 복사..."
sudo cp nginx.conf /etc/nginx/sites-available/autoqa
sudo ln -sf /etc/nginx/sites-available/autoqa /etc/nginx/sites-enabled/autoqa
sudo rm -f /etc/nginx/sites-enabled/default

# Nginx 문법 확인 (SSL 인증서가 아직 없으므로 self-signed 사용)
sudo mkdir -p /etc/nginx/ssl
if [[ ! -f /etc/nginx/ssl/self-signed.crt ]]; then
  sudo openssl req -x509 -nodes -days 1 -newkey rsa:2048 \
    -keyout /etc/nginx/ssl/self-signed.key \
    -out /etc/nginx/ssl/self-signed.crt \
    -subj "/CN=placeholder"
fi
sudo nginx -t && sudo systemctl reload nginx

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
echo "■ SSL 인증서 발급 (도메인 DNS가 이 EC2 IP를 가리킨 후)"
echo "  sudo certbot --nginx -d ${DOMAIN}"
echo ""
echo "■ CloudWatch Agent 시작"
echo "  sudo /opt/aws/amazon-cloudwatch-agent/bin/amazon-cloudwatch-agent-ctl \\"
echo "    -a fetch-config -m ec2 -s \\"
echo "    -c file:/home/\$USER/ec2-setup/cloudwatch-agent.json"
echo ""
echo "■ 컨테이너 실행"
echo "  cd /opt/autoqa && docker compose -f /home/\$USER/ec2-setup/docker-compose.yml up -d"
