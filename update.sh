#!/usr/bin/env bash
# ==============================================================================
# Sidebar Doctor Assistant - Branch-Aware Update from GitHub (Linux)
# ==============================================================================
set -e

# ANSI Color codes
GREEN='\033[0;32m'
BLUE='\033[0;34m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

echo -e "${BLUE}==================================================================${NC}"
echo -e "${GREEN}   Sidebar Doctor Assistant - อัปเดตระบบจาก GitHub${NC}"
echo -e "${BLUE}==================================================================${NC}"

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SERVER_DIR="$APP_DIR/server"

cd "$APP_DIR"
git config --system --add safe.directory "$APP_DIR" 2>/dev/null || true
git config --global --add safe.directory "$APP_DIR" 2>/dev/null || true

# ตรวจจับ Branch ปัจจุบันโดยอัตโนมัติ (fallback เป็น main หากอยู่ในสถานะ detached HEAD)
BRANCH="$(git -c safe.directory=* rev-parse --abbrev-ref HEAD 2>/dev/null || echo "main")"
if [ -z "$BRANCH" ] || [ "$BRANCH" = "HEAD" ]; then
  BRANCH="main"
fi

echo -e "${BLUE}• โฟลเดอร์ติดตั้ง: ${NC}$APP_DIR"
echo -e "${BLUE}• Branch เป้าหมาย : ${NC}$BRANCH"

echo -e "\n${BLUE}[1/3] ดึงข้อมูลอัปเดตล่าสุดจาก GitHub (origin/$BRANCH)...${NC}"
# เคลียร์การเปลี่ยนแปลงไฟล์โค้ดในเครื่องเซิร์ฟเวอร์ให้อัตโนมัติ (ไม่แตะต้อง config.json หรือ data)
git -c safe.directory=* checkout -- . 2>/dev/null || true
# ดึงและอัปเดตโค้ดล่าสุดจาก origin/$BRANCH
git -c safe.directory=* fetch origin "$BRANCH" 2>/dev/null || true
git -c safe.directory=* reset --hard "origin/$BRANCH" 2>/dev/null || git -c safe.directory=* pull origin "$BRANCH"

echo -e "\n${BLUE}[2/3] อัปเดต dependencies และสิทธิ์ไฟล์...${NC}"
cd "$SERVER_DIR"
npm install --production --no-audit --no-fund
SERVICE_USER="www-data"
if id "$SERVICE_USER" >/dev/null 2>&1; then
  chown -R "$SERVICE_USER:$SERVICE_USER" "$APP_DIR" || true
  chmod 775 "$SERVER_DIR" || true
fi

echo -e "\n${BLUE}[3/3] ตรวจสอบ Service และรีสตาร์ต...${NC}"
# ตรวจจับชื่อ systemd service อัตโนมัติ (รองรับ SERVICE_NAME env override)
if [ -n "${SERVICE_NAME:-}" ]; then
  DETECTED_SERVICE="$SERVICE_NAME"
elif [ -f "/etc/systemd/system/doctor-assistant-ai.service" ] && {
  echo "$BRANCH" | grep -qi "ai" || echo "$(basename "$APP_DIR")" | grep -qi "ai"
}; then
  DETECTED_SERVICE="doctor-assistant-ai.service"
else
  DETECTED_SERVICE="doctor-assistant.service"
fi

case "$DETECTED_SERVICE" in
  *.service) ;;
  *) DETECTED_SERVICE="${DETECTED_SERVICE}.service" ;;
esac

SERVICE_FILE="/etc/systemd/system/$DETECTED_SERVICE"
echo -e "${BLUE}• Service เป้าหมาย: ${NC}$DETECTED_SERVICE"

if [ -f "$SERVICE_FILE" ]; then
  if ! grep -q "ALLOW_REMOTE_SETUP" "$SERVICE_FILE"; then
    sudo sed -i '/\[Service\]/a Environment=ALLOW_REMOTE_SETUP=true' "$SERVICE_FILE" || true
    sudo systemctl daemon-reload || true
  fi
fi

if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet "$DETECTED_SERVICE"; then
  sudo systemctl restart "$DETECTED_SERVICE"
  echo -e "${GREEN}✓ รีสตาร์ต $DETECTED_SERVICE เรียบร้อยแล้ว${NC}"
else
  echo -e "${YELLOW}! ไม่พบหรือไม่ได้เปิดใช้งาน $DETECTED_SERVICE กรุณารีสตาร์ตเซอร์วิสด้วยตนเอง${NC}"
fi

echo -e "\n${GREEN}==================================================================${NC}"
echo -e "${GREEN}   ✓ อัปเดตระบบ (branch: $BRANCH) เสร็จสมบูรณ์เรียบร้อยแล้ว!${NC}"
echo -e "${GREEN}==================================================================${NC}\n"
