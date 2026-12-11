# BÁO CÁO TRIỂN KHAI & KIỂM THỬ DỰ ÁN EduV (`REPORTS.md`)

> **Quy tắc sử dụng**: Giữ nguyên **Form Mẫu Ban Đầu** bên dưới, không ghi đè trực tiếp lên form mẫu. Mỗi đợt triển khai mới sẽ copy toàn bộ form mẫu đó và tạo một **Bản ghi** đầy đủ ở phần bên dưới.

# AGENT ACTIVITY LOG
> Nhật ký quyết định, thực thi và bàn giao công việc của AI Agents  
> **Nguyên tắc:** Agent ghi nhận trung thực – Human kiểm soát quyết định cuối cùng.

---

## PHIÊN LÀM VIỆC #{{SESSION_NUMBER}}

### 1. Thông tin phiên

| Thuộc tính | Nội dung |
|---|---|
| Session ID | `SESSION-XXX` |
| Agent | |
| Thời gian bắt đầu | |
| Thời gian kết thúc | |
| Trạng thái | `COMPLETED / PARTIAL / BLOCKED` |
| Công việc chính | |

### 2. Thống kê hoạt động

| Phân loại | Số lượng |
|---|---:|
| Quyết định tự thực hiện | 0 |
| Quyết định chưa thực hiện | 0 |
| Quyết định chưa thể tự quyết định | 0 |
| **Tổng số quyết định** | **0** |

**Quy ước:**
- Đã thực hiện: Agent đã tự đưa ra quyết định và hoàn thành hành động.
- Chưa thực hiện: Agent đã xác định được hành động cần làm nhưng chưa triển khai.
- Chưa thể tự quyết định: Agent thiếu thông tin, quyền hạn hoặc cần Human đưa ra quyết định.

---

### 3. Quyết định đã tự thực hiện

> Agent ghi tất cả quyết định đã tự đưa ra và thực sự triển khai trong phiên.

#### Quyết định #01

- **Công việc:**
- **Quyết định đã đưa ra:**
- **Lý do lựa chọn:**
- **Phương án khác đã cân nhắc:**
- **Hành động đã thực hiện:**
- **File/module bị ảnh hưởng:**
- **Kết quả:**
- **Rủi ro hoặc ảnh hưởng tiềm ẩn:**

**Human Review**

- [ ] Đồng ý với quyết định.
- [ ] Yêu cầu chỉnh sửa.
- [ ] Không chấp nhận.

**Ý kiến / hướng xử lý của Human:**

> [ HUMAN INPUT AREA ]

**Trạng thái phê duyệt:** `PENDING`

---

### 4. Quyết định chưa thực hiện

> Agent đã xác định được hướng hành động nhưng chưa thực hiện.

#### Công việc #01

- **Công việc cần thực hiện:**
- **Lý do chưa thực hiện:**
- **Mức độ ưu tiên:** `HIGH / MEDIUM / LOW`
- **Điều kiện cần để thực hiện:**
- **Hậu quả nếu tiếp tục trì hoãn:**

**Human Review**

- [ ] Cho phép thực hiện.
- [ ] Yêu cầu thay đổi phương án.
- [ ] Hủy công việc.
- [ ] Giữ lại cho phiên tiếp theo.

**Hướng giải quyết / chỉ dẫn của Human:**

> [ HUMAN INPUT AREA ]

**Trạng thái:** `PENDING`

---

### 5. Quyết định chưa thể tự quyết định

> Agent gặp vấn đề vượt quá quyền hạn hoặc chưa đủ cơ sở để tự đưa ra quyết định.

#### Vấn đề #01

- **Vấn đề cần giải quyết:**
- **Thông tin hiện có:**
- **Thông tin còn thiếu:**
- **Tại sao Agent không thể tự quyết định:**
- **Các phương án khả thi:**
- **Rủi ro của từng phương án:**
- **Đề xuất của Agent (nếu có):**

**Human Decision**

- [ ] Chấp thuận phương án đề xuất.
- [ ] Chọn phương án khác.
- [ ] Yêu cầu Agent nghiên cứu thêm.
- [ ] Tạm hoãn quyết định.

**Quyết định / hướng giải quyết của Human:**

> [ HUMAN INPUT AREA ]

**Trạng thái:** `WAITING_FOR_HUMAN`

---

### 6. Tổng kết công việc

- **Công việc đã hoàn thành:**
- **Công việc còn dang dở:**
- **Các file đã tạo:**
- **Các file đã chỉnh sửa:**
- **Các file đã xóa:**
- **Lỗi phát hiện được:**
- **Rủi ro còn tồn tại:**
- **Công việc đề xuất cho phiên tiếp theo:**

---

### 7. HUMAN APPROVAL — MAIN BRANCH GATE

> Khu vực dành riêng cho Human. Agent không được tự điền hoặc thay đổi quyết định phê duyệt.

**Tình trạng thay đổi:**

- [ ] Chưa kiểm tra.
- [ ] Đã kiểm tra.
- [ ] Đã yêu cầu chỉnh sửa.

**Quyết định đưa thay đổi lên MAIN:**

- [ ] APPROVED — Cho phép Push/Merge lên `main`.
- [ ] REJECTED — Không cho phép đưa lên `main`.
- [ ] REVISION REQUIRED — Yêu cầu Agent sửa trước khi xét duyệt.
- [ ] HOLD — Tạm hoãn.

**Phạm vi được phê duyệt:**

> [ HUMAN INPUT AREA ]

**Lý do / nhận xét:**

> [ HUMAN INPUT AREA ]

**Human Approval:**

| Thuộc tính | Nội dung |
|---|---|
| Người phê duyệt | |
| Thời gian phê duyệt | |
| Commit / Branch liên quan | |
| Trạng thái cuối cùng | `PENDING` |

---

### 8. Bàn giao phiên tiếp theo

- [ ] Đã cập nhật toàn bộ số liệu.
- [ ] Đã ghi lại tất cả quyết định.
- [ ] Đã ghi lại các vấn đề cần Human xử lý.
- [ ] Đã ghi nhận trạng thái Git.
- [ ] Đã giữ nguyên các quyết định chưa được phê duyệt.

**Ghi chú bàn giao:**

> [ AGENT HANDOVER AREA ]

---

**END OF SESSION #{{SESSION_NUMBER}}**

---

## DANH SÁCH CÁC PHIÊN LÀM VIỆC

> Mỗi phiên mới sau này (từ `#04` trở đi) tạo thêm thư mục `Phiên #0X/report#0X.md` (copy từ **Form Mẫu Ban Đầu** ở trên) và thêm 1 dòng liên kết vào danh sách bên dưới.

- [Phiên #01 — 2026-12-08 13:37 — Triển khai đầy đủ 5 yêu cầu YoTutor + Chat 2 chiều + VNPay Sandbox & Escrow](<Phiên #01/report#01.md>)
- [Phiên #02 — 2026-12-08 19:55 — Virtual Supabase, Techcombank Demo + OCR, Ví & Rút tiền, Siết Resign](<Phiên #02/report#02.md>)
- [Phiên #03 — 2026-12-09 14:38 — Ép Supabase duy nhất, Test trên Supabase Cloud, Quản lý TK Ngân hàng](<Phiên #03/report#03.md>)
- [Phiên #04 — 2026-12-11 16:19 — Sửa UI Impeccable + mobile header, Quy trình Techcombank 4 bước, Rút 50k gia sư, Merge origin/main (5/5 vòng offline 6/6 PASS; npm test blocked 28P01, chưa push)](<Phiên #04/report#04.md>)
