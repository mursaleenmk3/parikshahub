import PDFDocument from "pdfkit";
import QRCode from "qrcode";

type AdmitCardDetails = {
  candidateName: string;
  applicationId: string;
  examId: string;
  centreName: string;
  district: string;
  shiftNumber: number;
  startsAt: Date;
  seatNumber: number;
  version: number;
  qrToken: string;
};

export async function generateAdmitCardPDF(
  details: AdmitCardDetails
): Promise<Buffer> {
  const qr = await QRCode.toBuffer(details.qrToken);

  const examTime = details.startsAt.toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
  });

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margin: 50,
    });

    const chunks: Buffer[] = [];

    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    doc.fontSize(24).text("ParikshaHub", {
      align: "center",
    });

    doc.fontSize(18).text("Examination Admit Card", {
      align: "center",
    });

    doc.moveDown(2);

    doc.fontSize(12);

    doc.text(`Candidate: ${details.candidateName}`);
    doc.text(`Application ID: ${details.applicationId}`);
    doc.text(`Exam: ${details.examId}`);
    doc.text(`Centre: ${details.centreName}`);
    doc.text(`District: ${details.district}`);
    doc.text(`Shift: ${details.shiftNumber}`);
    doc.text(`Exam time (IST): ${examTime}`);
    doc.text(`Seat number: ${details.seatNumber}`);

    doc.moveDown(2);

    doc.image(qr, {
      fit: [120, 120],
      align: "center",
    });

    doc.moveDown();

    doc.fontSize(10).text(
      `Admit Card Version: ${details.version}`,
      { align: "center" }
    );

    doc.end();
  });
}