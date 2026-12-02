// Render one PDF page to PNG for spot-checking (no poppler needed).
// Usage: swift render-pdf-page.swift <pdf> <page (1-based)> <out.png>
import AppKit
import PDFKit

let a = CommandLine.arguments
guard a.count == 4, let pageNo = Int(a[2]), pageNo >= 1 else {
    FileHandle.standardError.write("usage: swift render-pdf-page.swift <pdf> <page> <out.png>\n".data(using: .utf8)!)
    exit(2)
}
guard let doc = PDFDocument(url: URL(fileURLWithPath: a[1])) else {
    FileHandle.standardError.write("cannot open PDF: \(a[1])\n".data(using: .utf8)!)
    exit(1)
}
guard let page = doc.page(at: pageNo - 1) else {
    FileHandle.standardError.write("page \(pageNo) out of range (1-\(doc.pageCount))\n".data(using: .utf8)!)
    exit(1)
}
let img = page.thumbnail(of: NSSize(width: 1100, height: 620), for: .mediaBox)
guard let tiff = img.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
      let png = rep.representation(using: .png, properties: [:]) else { exit(1) }
do { try png.write(to: URL(fileURLWithPath: a[3])) } catch { exit(1) }
