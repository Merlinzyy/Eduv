# EduV · Nền tảng kết nối Gia sư & Học viên

Website tìm gia sư theo môn học, hình thức dạy và khu vực (bản đồ Leaflet.js), tích hợp trò chuyện thời gian thực 2 chiều (Socket.IO), tạo lớp học & thanh toán chuyển khoản Techcombank đối chiếu OCR với cơ chế tạm giữ Escrow, ví rút tiền và đánh giá sau hoàn thành khóa học.

## Cài đặt & Chạy cục bộ

Yêu cầu **Node.js 24 trở lên**.

```powershell
npm install
copy .env.example .env
npm start
```

Mở `http://127.0.0.1:3000`.

### Deploy trên Render

Tạo **Web Service** với các thiết lập:

- **Root Directory**: để trống vì `package.json` nằm ở gốc repository.
- **Build Command**: `npm ci`.
- **Start Command**: `npm start`.
- **Environment**: đặt `HOST=0.0.0.0`; dùng biến `PORT` do Render cấp, không cần đặt thủ công.

Server đọc `process.env.PORT` và lắng nghe trên `0.0.0.0` theo [yêu cầu port binding của Render](https://render.com/docs/web-services#port-binding). Khi không có `PORT`, server dùng port `3000` để chạy local. Các biến database, JWT và Supabase được cấu hình trong **Environment** theo `.env.example`.

### Kiểm tra cú pháp & Chạy kiểm thử tự động

```powershell
npm run check
npm test
```

## Tài khoản mẫu (Demo Quick-Login)

Hệ thống dùng JWT lưu riêng theo từng tab (`sessionStorage`), cho phép mở song song 3 tab với 3 vai trò khác nhau trên cùng một trình duyệt:

| Vai trò | Email mẫu | Mật khẩu |
| --- | --- | --- |
| Người dùng / Học viên | `hvien@eduv.test` | `EduvDemo2026!` |
| Gia sư | `linh@eduv.test` | `EduvDemo2026!` |
| Quản trị viên | `admin@eduv.test` | `EduvDemo2026!` |

## Các luồng nghiệp vụ chính

1. **Xác thực & Phân quyền (FR-003)**: `bcryptjs` (async) + JWT (`sessionStorage`), bảo vệ toàn bộ API và `/api/admin/*` bằng middleware RBAC.
2. **Trò chuyện thời gian thực 2 chiều (FR-002)**:
   - Socket.IO xác thực JWT, bố cục khung chat **15% Inbox (trái) / 85% Khung chat (phải)**, header có nút **Thu nhỏ (`—`)** và **Tắt (`×`)**.
   - Hỗ trợ: trạng thái online/offline, đặt biệt danh riêng, đếm tin chưa đọc (`is_read`), auto-link, **gửi tối đa 10 ảnh/tệp tài liệu trong 1 lần gửi với tổng dung lượng nhỏ hơn 10MB**, **từ chối tuyệt đối mọi định dạng video** (MIME, đuôi tệp và magic bytes).
   - Ảnh/tệp lưu ở bucket riêng tư và chỉ truy cập qua **Signed URL** có chữ ký & thời hạn cho đúng thành viên đoạn chat.
3. **Tạo lớp học, Thanh toán Techcombank + OCR & Escrow (FR-001)**:
   - **Gia sư** có thể tạo nhiều đề nghị lớp học đồng thời cho nhiều học viên khác nhau (`pending`).
   - **Học viên** xác nhận tham gia (`awaiting_payment`) và chuyển khoản Techcombank trên pop-up thanh toán, sau đó hệ thống đối chiếu **OCR biên lai** (số tiền, mã nội dung chuyển khoản, tài khoản Techcombank nhận).
   - Tiền vào trạng thái `held_in_escrow` (phí sàn **7,2%**), lớp chuyển `active` và tăng số học viên.
   - Mỗi buổi có lịch cụ thể do hai bên chấp nhận và xác nhận kết quả độc lập sau giờ kết thúc. Chỉ khi đủ số buổi được công nhận, không còn vấn đề/yêu cầu hủy và **cả hai xác nhận hoàn thành khóa**, hệ thống mới tất toán (`released`) vào ví gia sư.
   - Yêu cầu hủy khóa đang học sẽ chụp hồ sơ điểm danh, tạm dừng lịch tương lai và khóa tất toán tự động. **Admin** đối chiếu phản hồi, bằng chứng và nhật ký để giải ngân, hoàn toàn bộ hoặc chia học phí (`partially_refunded`); có thể cho tiếp tục khóa và giữ tiền trong Escrow. Không ghi thay xác nhận của học viên/gia sư khi Admin quyết định.
   - Hỗ trợ gửi **Yêu cầu rút tiền (`withdrawal_requests`)** về tài khoản ngân hàng và Admin duyệt chuyển khoản.
   - Chặn xin ngừng làm gia sư (`409 Conflict`) khi còn khóa học chưa hoàn tất, tiền tạm giữ Escrow, hoặc số dư ví chưa rút hết về 0đ. Khi chờ duyệt ngừng dạy, gia sư vẫn tìm thấy trên tìm kiếm với nhãn **Đã ngừng hoạt động** và chat tạm khóa gửi/nhận tin nhắn mới.
4. **Đánh giá & Xếp hạng (FR-004)**: Chỉ cho phép học viên đánh giá 1–5 sao (1 lần) khi lớp đạt `completed`; trigger SQL tự động cập nhật `rating` và `review_count`.
5. **Lưu trữ (FR-005)**: Hỗ trợ **Supabase Cloud PostgreSQL (`DATABASE_URL`)** + **Supabase Private Storage (`SUPABASE_URL`)**; khi chưa có URL chính thức sẽ tự động chạy **Virtual Supabase PostgreSQL (`@electric-sql/pglite`)** theo đúng `database/schema.sql` và **Virtual Supabase Private Storage (Signed URLs)** — không dùng SQLite hay lưu trữ local disk.

## Điểm danh hai phía và xử lý hủy khóa

- Học viên/gia sư mở **Lịch học & điểm danh** trong thẻ chat hoặc **Tài khoản → Lớp học & Giao dịch**. Đề nghị ngày, giờ (UTC+7), hình thức học; bên còn lại đồng ý hoặc từ chối. Đổi lịch/học bù giữ lại lịch và xác nhận cũ theo phiên bản.
- Sau giờ kết thúc của lịch đã chấp nhận, mỗi bên chọn **Đã học đủ buổi**, **Chưa học / đã hoãn** hoặc **Có vấn đề**. Chỉ hai xác nhận khớp “đã học đủ” hoặc quyết định có lý do của Admin mới công nhận buổi học. Xác nhận không được ghi đè; phản ánh bổ sung được lưu riêng.
- Phản hồi trong 48 giờ. Server chạy kiểm tra mỗi phút và khi khởi động, gửi tin nhắc trong chat sau 24 giờ và thông báo quá hạn sau 48 giờ, có chống gửi trùng. Quá hạn không tự xác nhận hay tự giải ngân; Admin xem trong **Điểm danh & yêu cầu hủy**.
- Yêu cầu hủy chọn buổi liên quan, lý do và tối đa 10 ảnh/tài liệu với tổng dung lượng dưới 10MB. Bên còn lại gửi phản hồi/bằng chứng. Tệp riêng tư được cấp Signed URL cho thành viên lớp hoặc Admin được phép xem hồ sơ.
- Phí sàn được phân bổ từ phí đã chốt tại thanh toán trên phần học phí Admin công nhận. Ví dụ khóa 8 × 180.000đ, công nhận 3 buổi: gia sư 501.120đ, hoàn ví học viên 900.000đ, phí sàn 38.880đ. Không tự phạt vắng học hoặc hủy sát giờ. Hoàn về ví chưa phải chuyển về ngân hàng; rút tiền vẫn qua quy trình duyệt hiện có.
- Lớp cũ không được tự tạo lịch sử đã học hoặc tự chấp nhận chính sách mới. Cả hai phải chấp nhận chính sách `dual-v1` trước khi áp dụng chia học phí một phần. Giải ngân/hoàn toàn bộ vẫn cần Admin ghi căn cứ.
- Schema PostgreSQL được cập nhật khi server khởi động qua `database/schema.sql`. Hồ sơ mới nằm trong `course_sessions`, `session_attestations`, `attendance_events`, `course_disputes`, `dispute_responses`, `payment_settlements`, `attendance_notifications`. Các luồng điểm danh, hủy, tất toán dùng khóa hàng lớp; tất toán có ràng buộc duy nhất theo thanh toán và cập nhật ví trong một giao dịch.
