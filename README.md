# Sidebar Doctor Assistant (LP Sidebar)
## ระบบผู้ช่วยแพทย์อัจฉริยะข้างโต๊ะตรวจ HOSxP (Clinical Decision Support Sidebar)

> **เวอร์ชัน:** 1.0 (Build 20261109.01)  
> ระบบแสดงผลข้อมูลผู้ป่วย แจ้งเตือนความปลอดภัยด้านยา (Drug Safety) และสนับสนุนการตัดสินใจทางคลินิก (Clinical Decision Support) ข้างหน้าจอ HOSxP โดยทำงานแบบ **อ่านอย่างเดียว 100% (Zero-Write)** ไม่แก้ไขฐานข้อมูล HOSxP ของโรงพยาบาล

---

## 🏗️ สถาปัตยกรรมระบบ (System Architecture)

ระบบถูกออกแบบโครงสร้างให้ทำงานร่วมกับ HOSxP อย่างราบรื่น โดยรันบริการบนพอร์ตเริ่มต้น **`3030`**:

```mermaid
flowchart TD
    HOSxP["หน้าต่างโปรแกรม HOSxP (ห้องตรวจแพทย์)"]
    
    subgraph Companion["🩺 ไอคอนพี่หมอ (Desktop Companion)"]
        Scanner["Zero-Touch Scanner (สแกนตรวจจับ VN/HN อัตโนมัติ)"]
        Actions["ตัวควบคุมการแสดงผลและการตั้งค่า"]
    end
    
    subgraph SidebarApp["🏥 Sidebar Doctor Assistant Server (Port 3030)"]
        Setup["หน้าตั้งค่าระบบ (/setup/)"]
        Install["หน้าดาวน์โหลด Companion (/install/)"]
        Sidebar["Sidebar Doctor Assistant CDS (/assistant/)"]
        CDS["ระบบสนับสนุนการตัดสินใจทางคลินิก (eGFR, CrCl, Drug Alert, Care Gap)"]
    end

    DB_HOSxP[(ฐานข้อมูล HOSxP - MySQL / MariaDB)]

    HOSxP --> Scanner
    Scanner --> Actions
    
    Actions -- "คลิกเปิดแถบผู้ช่วยแพทย์" --> Sidebar
    Sidebar --> CDS
    Sidebar -- "อ่านอย่างเดียว 100% (SELECT)" --> DB_HOSxP
```

### การทำงานของแต่ละส่วน:
1. **Sidebar Doctor Assistant (Server บริการบน Port 3030):**
   * รันบนพอร์ตเริ่มต้น **`3030`** (URL: `http://<SERVER_IP>:3030/assistant/`)
   * **สนับสนุนการตัดสินใจทางคลินิก (CDS):** คำนวณค่า eGFR (CKD-EPI 2021) และ CrCl (Cockcroft-Gault) อัตโนมัติ, แจ้งเตือนการปรับขนาดยาไต (Renal Dose Adjustment) ตามเกณฑ์ HOSxP และ KDIGO, ตรวจจับภาวะวิกฤต (Sepsis / Dengue), ติดตาม Care Gap โรคเรื้อรัง (uACR / LDL / Hct), แสดงประวัติแพ้ยา และรายการยาเดิม
   * **Zero-Write Guarantee:** อ่านข้อมูลด้วยสิทธิ์ `SELECT` เท่านั้น ไม่มีการเขียนหรือแก้ไขฐานข้อมูล HOSxP ของโรงพยาบาล
2. **Doctor Assistant Companion (ไอคอนพี่หมอบนหน้าจอเครื่องตรวจ):**
   * โปรแกรมขนาดเล็กสำหรับเครื่องตรวจแพทย์ มีทางลัดไอคอนพี่หมอบนหน้าจอ Desktop
   * **ตรวจจับคนไข้อัตโนมัติ (Zero-Touch Scanner):** เมื่อแพทย์เปิดดูคนไข้ใน HOSxP โปรแกรมจะสแกนหาเลข VN/HN และส่งมายังแถบผู้ช่วยแพทย์ทันทีโดยที่แพทย์ไม่ต้องพิมพ์ค้นหาซ้ำ
   * **คลิกเปิดผู้ช่วยแพทย์:** คลิกที่ไอคอนพี่หมอเพื่อเปิดหรือเรียกแถบ Sidebar Doctor Assistant ให้มาแนบชิดขอบขวาของหน้าจอข้าง HOSxP
   * **เมนูคลิกขวา:** สลับเปิด/ปิดระบบ หรือกำหนด URL ของเซิร์ฟเวอร์โรงพยาบาลได้ง่ายดาย

---

## 🚀 ติดตั้งด่วนผ่าน GitHub (Quick Install)

### 🐧 สำหรับ Linux Server (Ubuntu 20.04+, Debian 11+, AlmaLinux 8+, Rocky 8+)
คัดลอกและวางคำสั่งต่อไปนี้ใน Terminal เพื่อติดตั้งและเริ่ม Service อัตโนมัติ:

```bash
git clone https://github.com/issarapong-suya/LP-Sidebar-Assistant.git
cd LP-Sidebar-Assistant
sudo bash install.sh
```
*สคริปต์ `install.sh` จะตรวจสอบ Node.js 22 LTS, ติดตั้ง dependencies, ตั้งค่า `systemd` service (`doctor-assistant.service`), และเปิด Firewall พอร์ต 3030 ให้อัตโนมัติ*

---

### 💻 สำหรับ Windows Server / Windows 10/11
เปิด Command Prompt หรือ PowerShell ในโฟลเดอร์ที่ต้องการติดตั้ง:

```cmd
git clone https://github.com/issarapong-suya/LP-Sidebar-Assistant.git
cd LP-Sidebar-Assistant
install-windows.bat
```
*(ต้องการ Node.js 22 LTS ขึ้นไป ดาวน์โหลดได้จาก [nodejs.org](https://nodejs.org/))*

---

### 🔄 การอัปเดตเวอร์ชันใหม่ในอนาคต (Updating)
เมื่อมีการปรับปรุงโค้ดหรือฟีเจอร์ใหม่ สามารถสั่งอัปเดตได้ด้วยคำสั่งเดียว (สคริปต์จะตรวจจับ **branch ปัจจุบัน** โดยอัตโนมัติ):
* **Linux:** `sudo bash update.sh` (รองรับระบุชื่อเซอร์วิสเอง เช่น `SERVICE_NAME=doctor-assistant-ai.service sudo -E bash update.sh`)
* **Windows:** ดับเบิลคลิก `update-windows.bat`

### 🧩 การรัน `feat/local-ai` คู่ขนานกับระบบหลัก (Parallel Deployment)
หากต้องการทดลองใช้งานสาย `feat/local-ai` บนเซิร์ฟเวอร์เดียวกับที่รันระบบหลัก (`main`) อยู่แล้วบนพอร์ต `3030` หรือ `3031` ให้ติดตั้งแยกกันเพื่อไม่ให้กระทบระบบจริง:
* **โฟลเดอร์แยก:** เช่น `/opt/doctor-assistant-ai` (แยก `config.json` และฐานข้อมูล SQLite Audit อิสระ)
* **พอร์ตว่าง:** กำหนดพอร์ตแยก เช่น `3032` หรือ `3040` (`PORT=3032 sudo -E bash install.sh`)
* **Systemd Service แยก:** เช่น `doctor-assistant-ai.service` (สคริปต์ `update.sh` จะตรวจจับให้อัตโนมัติเมื่อชื่อโฟลเดอร์หรือ branch มีคำว่า `ai`)
* **Local AI เป็น Optional:** หากยังไม่เปิดใช้งาน `/setup/ai/` ระบบหลักยังคงทำงานได้ตามปกติ 100%

---

## 📌 ขั้นตอนเริ่มต้นใช้งานหลังติดตั้ง (Post-Installation)

1. **ตั้งค่าการเชื่อมต่อฐานข้อมูล HOSxP (Setup Wizard):**
   - เปิดบราวเซอร์ไปที่: `http://<SERVER_IP>:3030/setup/` (หรือ `http://localhost:3030/setup/`)
   - ทดสอบการเชื่อมต่อฐานข้อมูล HOSxP (ต้องใช้สิทธิ์ `SELECT` เท่านั้น)
   - ระบุชื่อโรงพยาบาลและวงเครือข่ายที่อนุญาต (LAN Subnets)
   - ระบบจะตรวจจับและจับคู่รหัส Lab (Creatinine, LDL, Hct, Platelet, uACR) ให้โดยอัตโนมัติ

2. **กระจายโปรแกรม Companion สู่เครื่องตรวจแพทย์ (Workstation Rollout):**
   - ให้แพทย์หรือเจ้าหน้าที่เปิดบราวเซอร์ไปที่: `http://<SERVER_IP>:3030/install/`
   - คลิกดาวน์โหลดโปรแกรม **Companion** แล้วเปิดไฟล์ขึ้นมา 1 ครั้ง
   - โปรแกรมจะติดตั้งตัวเองและตรวจจับหน้าจอ HOSxP โดยอัตโนมัติ ไม่ต้องกรอก URL หรือ Token ใดๆ

3. **หน้าจอทำงานของผู้ช่วยแพทย์ (Doctor Sidebar):**
   - เข้าผ่านไอคอนพี่หมอที่ถาดระบบ (System Tray) หรือเปิด URL: `http://<SERVER_IP>:3030/assistant/`

4. **หน้าตั้งค่าเพิ่มเติม (Optional Modules):**
   - **ตั้งค่า Local AI (On-Premise):** `http://<SERVER_IP>:3030/setup/ai/`
   - **ตั้งค่าการแสดงผล & Offline Fonts:** `http://<SERVER_IP>:3030/setup/display/`
   - **ตรวจสอบ Audit Log:** `http://<SERVER_IP>:3030/setup/audit/`

---

## 🛡️ สถาปัตยกรรมความปลอดภัยและ PDPA (Security & Compliance)

* **Zero-Write Database Guarantee:** เชื่อมต่อฐานข้อมูล HOSxP ด้วยสิทธิ์ **SELECT-Only 100%** ไม่มีการสั่ง `INSERT`, `UPDATE`, `DELETE`, `DROP` หรือสร้างตารางใดๆ ในฐานข้อมูลโรงพยาบาล
* **Local Audit Logging:** บันทึกประวัติการเข้าถึงข้อมูลตาม พ.ร.บ. คุ้มครองข้อมูลส่วนบุคคล (PDPA) จัดเก็บลงใน Local SQLite ภายในเครื่องเซิร์ฟเวอร์ ไม่ส่งข้อมูลออกภายนอก
* **Strict Network Isolation:** ระบบจะให้บริการเฉพาะเครื่องตรวจที่อยู่ในวงเครือข่าย LAN ที่ได้รับอนุญาตเท่านั้น
* **No External AI Dependency:** ประมวลผลและตัดสินใจทางคลินิกภายในเซิร์ฟเวอร์ของโรงพยาบาล ข้อมูลผู้ป่วยไม่หลุดออกสู่อินเทอร์เน็ต

---

## 📚 เอกสารคู่มือฉบับเต็ม (Documentation)

* 🛠️ **[คู่มือการติดตั้งสำหรับทีม IT (IT_INSTALL_GUIDE.md)](IT_INSTALL_GUIDE.md):**  
  ขั้นตอนติดตั้งบนเซิร์ฟเวอร์ การเปิด Firewall การตั้งค่า Database Read-Only และการรันระบบคู่ขนาน (`main` vs `feat/local-ai`)
* 👩‍⚕️ **[คู่มือการใช้งานสำหรับแพทย์และบุคลากร (USER_MANUAL.md)](USER_MANUAL.md):**  
  วิธีใช้งาน Companion, หน้าจอ Sidebar Doctor Assistant, การอ่านผลแจ้งเตือน และการตั้งค่าการแสดงผลส่วนตัว
* 📊 **[สไลด์นำเสนอผู้บริหารแบบออฟไลน์ (docs/executive-presentation.html)](docs/executive-presentation.html):**  
  เอกสารนำเสนอ 15 หน้า (HTML Offline 16:9 รองรับเต็มจอและพิมพ์เป็น PDF — ครอบคลุมฟีเจอร์ AI และเกณฑ์คลินิกครบถ้วน)
* 📖 **[คู่มือการติดตั้งระดับ Production (PRODUCTION_DEPLOYMENT_GUIDE.md)](PRODUCTION_DEPLOYMENT_GUIDE.md):**  
  ครอบคลุมการประเมินผลกระทบต่อระบบเดิม, การตั้งค่า Reverse Proxy (Nginx/IIS), คำสั่ง SQL สร้าง User สำหรับ DBA, และรายการตรวจสอบก่อนเปิดใช้งานจริง (Readiness Checklist)
* 🩺 **[คู่มือเกณฑ์และการตัดสินใจทางคลินิก (CLINICAL_DECISION_SUPPORT_SPEC.md)](CLINICAL_DECISION_SUPPORT_SPEC.md):**  
  สูตรคำนวณ eGFR (CKD-EPI 2021 / Cockcroft-Gault), เกณฑ์ปรับขนาดยาไต (Renal Dosing), การตรวจจับภาวะวิกฤต (Sepsis/Dengue), และ Care Gap โรคเรื้อรัง (uACR / LDL / Hct)
