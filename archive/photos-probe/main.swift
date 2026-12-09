// ThreeRT Photos Probe: what a native app can read from this Mac's Photos library.
// Reads through PhotoKit (the same path an app would use), writes a report and a few
// candidate images to ~/.threert/photos-probe/out. Nothing leaves the machine.
import AppKit
import AVFoundation
import CoreImage
import ImageIO
import Photos
import UniformTypeIdentifiers
import Vision

let outDir = URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent(".threert/photos-probe/out")
let started = Date()

func log(_ s: String) {
  let line = String(format: "[%7.1fs] ", Date().timeIntervalSince(started)) + s + "\n"
  FileHandle.standardError.write(line.data(using: .utf8)!)
  let url = outDir.appendingPathComponent("log.txt")
  if let h = try? FileHandle(forWritingTo: url) {
    h.seekToEndOfFile(); h.write(line.data(using: .utf8)!); try? h.close()
  } else {
    try? line.data(using: .utf8)!.write(to: url)
  }
}

func writeJSON(_ obj: Any, _ name: String) {
  if let d = try? JSONSerialization.data(withJSONObject: obj, options: [.prettyPrinted, .sortedKeys]) {
    try? d.write(to: outDir.appendingPathComponent(name))
  }
}

func thumb(_ a: PHAsset, _ size: CGFloat, timeout: Double = 45) -> CGImage? {
  let o = PHImageRequestOptions()
  o.deliveryMode = .highQualityFormat
  o.resizeMode = .fast
  o.isNetworkAccessAllowed = true
  o.isSynchronous = false
  let sem = DispatchSemaphore(value: 0)
  let lock = NSLock()
  var out: CGImage?
  var done = false
  let id = PHImageManager.default().requestImage(
    for: a, targetSize: CGSize(width: size, height: size), contentMode: .aspectFit, options: o
  ) { img, info in
    let degraded = (info?[PHImageResultIsDegradedKey] as? Bool) ?? false
    if degraded { return }
    lock.lock(); defer { lock.unlock() }
    if done { return }
    done = true
    out = img?.cgImage(forProposedRect: nil, context: nil, hints: nil)
    sem.signal()
  }
  if sem.wait(timeout: .now() + timeout) == .timedOut {
    PHImageManager.default().cancelImageRequest(id)
    return nil
  }
  return out
}

func primaryResource(_ a: PHAsset) -> PHAssetResource? {
  let res = PHAssetResource.assetResources(for: a)
  let want: PHAssetResourceType = a.mediaType == .video ? .video : .photo
  return res.first(where: { $0.type == want }) ?? res.first
}

func kv(_ r: PHAssetResource, _ key: String) -> Any? {
  r.responds(to: NSSelectorFromString(key)) ? r.value(forKey: key) : nil
}

func originalData(_ a: PHAsset, timeout: Double = 90) -> Data? {
  guard let r = primaryResource(a) else { return nil }
  let o = PHAssetResourceRequestOptions()
  o.isNetworkAccessAllowed = true
  var data = Data()
  var ok = false
  let sem = DispatchSemaphore(value: 0)
  PHAssetResourceManager.default().requestData(for: r, options: o, dataReceivedHandler: { data.append($0) }) { err in
    ok = err == nil
    sem.signal()
  }
  if sem.wait(timeout: .now() + timeout) == .timedOut { return nil }
  return ok ? data : nil
}

func writeJPEG(_ img: CGImage, _ url: URL, quality: Double = 0.85) {
  guard let dst = CGImageDestinationCreateWithURL(url as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else { return }
  CGImageDestinationAddImage(dst, img, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
  CGImageDestinationFinalize(dst)
}

func writePNG(_ img: CGImage, _ url: URL) {
  guard let dst = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil) else { return }
  CGImageDestinationAddImage(dst, img, nil)
  CGImageDestinationFinalize(dst)
}

// Depth (disparity) as an 8-bit grey image, near = white.
func depthImage(_ depth: AVDepthData) -> CGImage? {
  let d = depth.converting(toDepthDataType: kCVPixelFormatType_DisparityFloat32)
  let pb = d.depthDataMap
  CVPixelBufferLockBaseAddress(pb, .readOnly)
  defer { CVPixelBufferUnlockBaseAddress(pb, .readOnly) }
  let w = CVPixelBufferGetWidth(pb), h = CVPixelBufferGetHeight(pb)
  let stride = CVPixelBufferGetBytesPerRow(pb)
  guard let base = CVPixelBufferGetBaseAddress(pb) else { return nil }
  var vals = [Float](repeating: 0, count: w * h)
  for y in 0..<h {
    let row = base.advanced(by: y * stride).assumingMemoryBound(to: Float.self)
    for x in 0..<w { vals[y * w + x] = row[x] }
  }
  let finite = vals.filter { $0.isFinite }
  guard let lo = finite.min(), let hi = finite.max(), hi > lo else { return nil }
  var px = [UInt8](repeating: 0, count: w * h)
  for i in 0..<(w * h) {
    let v = vals[i].isFinite ? (vals[i] - lo) / (hi - lo) : 0
    px[i] = UInt8(max(0, min(255, v * 255)))
  }
  let cs = CGColorSpaceCreateDeviceGray()
  guard let prov = CGDataProvider(data: Data(px) as CFData) else { return nil }
  return CGImage(width: w, height: h, bitsPerComponent: 8, bitsPerPixel: 8, bytesPerRow: w, space: cs,
                 bitmapInfo: CGBitmapInfo(rawValue: 0), provider: prov, decode: nil, shouldInterpolate: true,
                 intent: .defaultIntent)
}

struct Vis {
  var labels: [String] = []
  var faces = 0
  var aesthetic: Float?
  var utility: Bool?
}

func vision(_ img: CGImage) -> Vis {
  var v = Vis()
  let classify = VNClassifyImageRequest()
  let faces = VNDetectFaceRectanglesRequest()
  var reqs: [VNRequest] = [classify, faces]
  var aest: VNRequest?
  if #available(macOS 15.0, *) {
    let r = VNCalculateImageAestheticsScoresRequest()
    reqs.append(r)
    aest = r
  }
  let h = VNImageRequestHandler(cgImage: img, options: [:])
  try? h.perform(reqs)
  if let obs = classify.results {
    v.labels = obs.filter { $0.confidence >= 0.5 }.prefix(4).map { $0.identifier }
  }
  v.faces = faces.results?.count ?? 0
  if #available(macOS 15.0, *), let r = aest as? VNCalculateImageAestheticsScoresRequest,
     let o = r.results?.first {
    v.aesthetic = o.overallScore
    v.utility = o.isUtility
  }
  return v
}

final class Probe {
  func run() {
    let t0 = Date()
    let opts = PHFetchOptions()
    opts.includeHiddenAssets = false
    opts.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: true)]
    let all = PHAsset.fetchAssets(with: opts)
    log("assets: \(all.count) (fetch \(Int(Date().timeIntervalSince(t0) * 1000)) ms)")

    let hiddenOpts = PHFetchOptions()
    hiddenOpts.includeHiddenAssets = true
    let withHidden = PHAsset.fetchAssets(with: hiddenOpts).count

    var media: [String: Int] = [:]
    var sub: [String: Int] = [:]
    var years: [String: Int] = [:]
    var source: [String: Int] = [:]
    var mp: [String: Int] = [:]
    var favorites = 0, located = 0, bursts = 0, edited = 0
    var videoSeconds = 0.0
    var cells: [String: (n: Int, lat: Double, lon: Double, y0: Int, y1: Int, idx: [Int])] = [:]
    var pools: [String: [Int]] = [:]
    var imageIdx: [Int] = []
    var byYear: [Int: [Int]] = [:]
    let cal = Calendar(identifier: .gregorian)

    var subtypes: [(String, PHAssetMediaSubtype)] = [
      ("panorama", .photoPanorama), ("hdr", .photoHDR), ("screenshot", .photoScreenshot),
      ("live", .photoLive), ("portrait", .photoDepthEffect), ("slomo", .videoHighFrameRate),
      ("timelapse", .videoTimelapse), ("cinematic", .videoCinematic), ("streamed", .videoStreamed),
    ]
    if #available(macOS 15.0, *) { subtypes.append(("spatial", .spatialMedia)) }

    all.enumerateObjects { a, i, _ in
      let mt = a.mediaType == .image ? "image" : a.mediaType == .video ? "video" : a.mediaType == .audio ? "audio" : "other"
      media[mt, default: 0] += 1
      var isShot = false
      for (name, s) in subtypes where a.mediaSubtypes.contains(s) {
        sub[name, default: 0] += 1
        if name == "screenshot" { isShot = true }
        if a.mediaType == .image { pools[name, default: []].append(i) }
      }
      if a.isFavorite {
        favorites += 1
        if a.mediaType == .image && !isShot { pools["favorite", default: []].append(i) }
      }
      if a.burstIdentifier != nil { bursts += 1 }
      if a.hasAdjustments { edited += 1 }
      if a.mediaType == .video { videoSeconds += a.duration }
      source["\(a.sourceType.rawValue)", default: 0] += 1
      let y = a.creationDate.map { cal.component(.year, from: $0) } ?? 0
      years["\(y)", default: 0] += 1
      let m = Double(a.pixelWidth * a.pixelHeight) / 1e6
      let b = m < 2 ? "<2" : m < 8 ? "2-8" : m < 13 ? "8-13" : m < 30 ? "13-30" : "30+"
      if a.mediaType == .image { mp[b, default: 0] += 1 }
      if a.mediaType == .image && !isShot {
        imageIdx.append(i)
        byYear[y, default: []].append(i)
      }
      if let loc = a.location {
        located += 1
        let lat = (loc.coordinate.latitude * 2).rounded() / 2, lon = (loc.coordinate.longitude * 2).rounded() / 2
        let k = "\(lat),\(lon)"
        var c = cells[k] ?? (0, lat, lon, y, y, [])
        c.n += 1; c.y0 = min(c.y0, y); c.y1 = max(c.y1, y)
        if a.mediaType == .image && !isShot { c.idx.append(i) }
        cells[k] = c
      }
    }
    log("pass 1 done: \(Int(Date().timeIntervalSince(t0) * 1000)) ms")

    // Local originals vs iCloud only, and the library's size.
    var local = 0, remote = 0, unknown = 0
    var bytes: Int64 = 0, localBytes: Int64 = 0
    let t1 = Date()
    all.enumerateObjects { a, i, _ in
      guard let r = primaryResource(a) else { unknown += 1; return }
      let size = (kv(r, "fileSize") as? NSNumber)?.int64Value ?? 0
      bytes += size
      if let la = kv(r, "locallyAvailable") as? NSNumber {
        if la.boolValue { local += 1; localBytes += size } else { remote += 1 }
      } else { unknown += 1 }
      if i % 5000 == 4999 { log("resources \(i + 1)") }
    }
    log("resources done: \(Int(Date().timeIntervalSince(t1) * 1000)) ms")

    var cloudMapped = 0
    let firstIds = (0..<min(all.count, 30)).map { all.object(at: $0).localIdentifier }
    let maps = PHPhotoLibrary.shared().cloudIdentifierMappings(forLocalIdentifiers: firstIds)
    for (_, r) in maps { if case .success = r { cloudMapped += 1 } }

    // Albums.
    var smart: [[String: Any]] = []
    let sa = PHAssetCollection.fetchAssetCollections(with: .smartAlbum, subtype: .any, options: nil)
    sa.enumerateObjects { c, _, _ in
      let n = PHAsset.fetchAssets(in: c, options: nil).count
      if n > 0 { smart.append(["title": c.localizedTitle ?? "?", "subtype": c.assetCollectionSubtype.rawValue, "count": n]) }
    }
    var albums: [[String: Any]] = []
    for kind in [PHAssetCollectionSubtype.albumRegular, .albumCloudShared, .albumSyncedAlbum] {
      PHAssetCollection.fetchAssetCollections(with: .album, subtype: kind, options: nil).enumerateObjects { c, _, _ in
        albums.append(["title": c.localizedTitle ?? "?", "kind": kind.rawValue,
                       "count": PHAsset.fetchAssets(in: c, options: nil).count])
      }
    }

    let topCells = cells.values.sorted { $0.n > $1.n }
    var report: [String: Any] = [
      "status": "authorized",
      "assets": all.count, "assetsIncludingHidden": withHidden,
      "media": media, "subtypes": sub, "years": years, "sourceType": source, "megapixels": mp,
      "favorites": favorites, "withLocation": located, "burstMembers": bursts, "edited": edited,
      "videoHours": videoSeconds / 3600,
      "originals": ["local": local, "iCloudOnly": remote, "unknown": unknown,
                    "totalGB": Double(bytes) / 1e9, "localGB": Double(localBytes) / 1e9],
      "cloudIdentifiersMapped": "\(cloudMapped)/\(firstIds.count)",
      "locationCells": cells.count,
      "topPlaces": topCells.prefix(30).map { ["lat": $0.lat, "lon": $0.lon, "count": $0.n, "years": "\($0.y0)-\($0.y1)"] },
      "smartAlbums": smart, "albums": albums,
    ]
    writeJSON(report, "report.json")
    log("report written")

    // Vision on a random sample of photos (thumbnails), for what the library is made of.
    var rng = SystemRandomNumberGenerator()
    let sample = Array(imageIdx.shuffled(using: &rng).prefix(300))
    var labelCount: [String: Int] = [:]
    var withFaces = 0, utility = 0, scored = 0, fetched = 0, failed = 0
    var aesSum: Float = 0
    let t2 = Date()
    for (k, i) in sample.enumerated() {
      guard let img = thumb(all.object(at: i), 360) else { failed += 1; continue }
      fetched += 1
      let v = vision(img)
      for l in v.labels { labelCount[l, default: 0] += 1 }
      if v.faces > 0 { withFaces += 1 }
      if let a = v.aesthetic { aesSum += a; scored += 1 }
      if v.utility == true { utility += 1 }
      if k % 50 == 49 { log("vision \(k + 1)/\(sample.count)") }
    }
    let thumbMs = fetched > 0 ? Date().timeIntervalSince(t2) * 1000 / Double(fetched) : 0
    report["visionSample"] = [
      "sampled": sample.count, "fetched": fetched, "failed": failed, "msPerThumbWithVision": thumbMs,
      "withFaces": withFaces, "utility": utility, "aestheticAvg": scored > 0 ? Double(aesSum / Float(scored)) : 0,
      "topLabels": labelCount.sorted { $0.value > $1.value }.prefix(40).map { "\($0.key) \($0.value)" },
    ]
    writeJSON(report, "report.json")
    log("vision done")

    // Candidates: favourites, portraits, panoramas, spatial, live, places, years.
    var picked: [(Int, String)] = []
    var seen = Set<Int>()
    func take(_ pool: [Int], _ n: Int, _ tag: String) {
      for i in pool.shuffled(using: &rng) where picked.filter({ $0.1 == tag }).count < n {
        if seen.insert(i).inserted { picked.append((i, tag)) }
      }
    }
    take(pools["favorite"] ?? [], 10, "fav")
    take(pools["portrait"] ?? [], 6, "portrait")
    take(pools["panorama"] ?? [], 5, "pano")
    take(pools["spatial"] ?? [], 4, "spatial")
    take(pools["live"] ?? [], 3, "live")
    for c in topCells.prefix(14) where !c.idx.isEmpty { take(c.idx, picked.filter { $0.1 == "place" }.count + 1, "place") }
    for y in byYear.keys.sorted() where y > 0 { take(byYear[y]!, picked.filter { $0.1 == "year" }.count + 1, "year") }

    let candDir = outDir.appendingPathComponent("cand")
    try? FileManager.default.createDirectory(at: candDir, withIntermediateDirectories: true)
    var cands: [[String: Any]] = []
    var tiles: [(CGImage, String)] = []
    var originalsRead = 0
    for (n, (i, tag)) in picked.enumerated() {
      let a = all.object(at: i)
      guard let img = thumb(a, 1600, timeout: 90) else { log("cand \(n) failed"); continue }
      let name = String(format: "%02d-%@.jpg", n, tag)
      writeJPEG(img, candDir.appendingPathComponent(name))
      let v = vision(img)
      var meta: [String: Any] = [
        "n": n, "file": name, "tag": tag, "id": a.localIdentifier,
        "date": a.creationDate.map { ISO8601DateFormatter().string(from: $0) } ?? "",
        "px": "\(a.pixelWidth)x\(a.pixelHeight)", "fav": a.isFavorite,
        "subtypes": subtypes.filter { a.mediaSubtypes.contains($0.1) }.map { $0.0 },
        "labels": v.labels, "faces": v.faces,
      ]
      if let l = a.location {
        meta["lat"] = (l.coordinate.latitude * 10).rounded() / 10
        meta["lon"] = (l.coordinate.longitude * 10).rounded() / 10
      }
      if let s = v.aesthetic { meta["aesthetic"] = s }
      if let u = v.utility { meta["utility"] = u }
      if let r = primaryResource(a), let la = kv(r, "locallyAvailable") as? NSNumber { meta["local"] = la.boolValue }
      // The original file: camera, depth, gain map, stereo pair. Only for a few (may download).
      let wantOriginal = tag == "portrait" || tag == "spatial" || tag == "pano" || originalsRead < 8
      if wantOriginal, let data = originalData(a) {
        originalsRead += 1
        meta["originalMB"] = Double(data.count) / 1e6
        if let src = CGImageSourceCreateWithData(data as CFData, nil) {
          meta["imagesInFile"] = CGImageSourceGetCount(src)
          meta["uti"] = (CGImageSourceGetType(src) as String?) ?? ""
          if let p = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [String: Any] {
            if let tiff = p[kCGImagePropertyTIFFDictionary as String] as? [String: Any] {
              meta["camera"] = "\(tiff["Make"] ?? "") \(tiff["Model"] ?? "")"
            }
            if let exif = p[kCGImagePropertyExifDictionary as String] as? [String: Any] {
              meta["lens"] = exif["LensModel"] ?? ""
            }
          }
          var aux: [String] = []
          let types: [(String, CFString)] = [
            ("disparity", kCGImageAuxiliaryDataTypeDisparity), ("depth", kCGImageAuxiliaryDataTypeDepth),
            ("portraitMatte", kCGImageAuxiliaryDataTypePortraitEffectsMatte),
            ("hdrGainMap", kCGImageAuxiliaryDataTypeHDRGainMap), ("isoGainMap", kCGImageAuxiliaryDataTypeISOGainMap),
            ("skinMatte", kCGImageAuxiliaryDataTypeSemanticSegmentationSkinMatte),
            ("skyMatte", kCGImageAuxiliaryDataTypeSemanticSegmentationSkyMatte),
          ]
          for (nm, t) in types where CGImageSourceCopyAuxiliaryDataInfoAtIndex(src, 0, t) != nil { aux.append(nm) }
          meta["aux"] = aux
          for t in [kCGImageAuxiliaryDataTypeDisparity, kCGImageAuxiliaryDataTypeDepth] {
            if let info = CGImageSourceCopyAuxiliaryDataInfoAtIndex(src, 0, t) as? [AnyHashable: Any],
               let dd = try? AVDepthData(fromDictionaryRepresentation: info) {
              meta["depthSize"] = "\(CVPixelBufferGetWidth(dd.depthDataMap))x\(CVPixelBufferGetHeight(dd.depthDataMap))"
              if let g = depthImage(dd) { writePNG(g, candDir.appendingPathComponent(String(format: "%02d-depth.png", n))) }
              break
            }
          }
        }
      }
      cands.append(meta)
      tiles.append((img, "\(n) \(tag)"))
      log("cand \(n) \(tag)")
    }
    writeJSON(cands, "candidates.json")

    // Contact sheet.
    let cols = 8, cell = 260
    let rows = (tiles.count + cols - 1) / cols
    if rows > 0, let ctx = CGContext(data: nil, width: cols * cell, height: rows * cell, bitsPerComponent: 8, bytesPerRow: 0,
                                     space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) {
      ctx.setFillColor(CGColor(gray: 0.08, alpha: 1)); ctx.fill(CGRect(x: 0, y: 0, width: cols * cell, height: rows * cell))
      let ns = NSGraphicsContext(cgContext: ctx, flipped: false)
      NSGraphicsContext.current = ns
      for (k, (img, label)) in tiles.enumerated() {
        let cx = (k % cols) * cell, cy = (rows - 1 - k / cols) * cell
        let s = min(Double(cell - 8) / Double(img.width), Double(cell - 28) / Double(img.height))
        let w = Double(img.width) * s, h = Double(img.height) * s
        ctx.draw(img, in: CGRect(x: Double(cx) + (Double(cell) - w) / 2, y: Double(cy) + 24 + (Double(cell - 28) - h) / 2, width: w, height: h))
        (label as NSString).draw(at: NSPoint(x: cx + 6, y: cy + 4), withAttributes: [
          .font: NSFont.boldSystemFont(ofSize: 15), .foregroundColor: NSColor.white])
      }
      NSGraphicsContext.current = nil
      if let sheet = ctx.makeImage() { writeJPEG(sheet, outDir.appendingPathComponent("contact.jpg"), quality: 0.8) }
    }
    report["elapsedSeconds"] = Date().timeIntervalSince(started)
    writeJSON(report, "report.json")
    log("done")
    FileManager.default.createFile(atPath: outDir.appendingPathComponent("DONE").path, contents: nil)
  }
}

// Are originals on this Mac? Read 60 random originals with network access off.
func localCheck() {
  let all = PHAsset.fetchAssets(with: nil)
  var rng = SystemRandomNumberGenerator()
  var local = 0, remote = 0, bytes = 0
  let t = Date()
  for i in (0..<all.count).shuffled(using: &rng).prefix(60) {
    guard let r = primaryResource(all.object(at: i)) else { continue }
    let o = PHAssetResourceRequestOptions()
    o.isNetworkAccessAllowed = false
    var n = 0
    var ok = false
    let sem = DispatchSemaphore(value: 0)
    PHAssetResourceManager.default().requestData(for: r, options: o, dataReceivedHandler: { n += $0.count }) { err in
      ok = err == nil; sem.signal()
    }
    _ = sem.wait(timeout: .now() + 30)
    if ok { local += 1; bytes += n } else { remote += 1 }
  }
  writeJSON(["local": local, "notLocal": remote, "MB": Double(bytes) / 1e6, "seconds": Date().timeIntervalSince(t)], "local.json")
  log("local check: \(local) local, \(remote) not local")
  FileManager.default.createFile(atPath: outDir.appendingPathComponent("DONE-local").path, contents: nil)
}

final class Delegate: NSObject, NSApplicationDelegate {
  func applicationDidFinishLaunching(_ n: Notification) {
    try? FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true,
                                             attributes: [.posixPermissions: 0o700])
    log("authorization before: \(PHPhotoLibrary.authorizationStatus(for: .readWrite).rawValue)")
    NSApp.activate(ignoringOtherApps: true)
    PHPhotoLibrary.requestAuthorization(for: .readWrite) { status in
      log("authorization: \(status.rawValue)")
      DispatchQueue.global(qos: .userInitiated).async {
        if (status == .authorized || status == .limited) && CommandLine.arguments.contains("local") {
          localCheck()
        } else if status == .authorized || status == .limited {
          Probe().run()
        } else {
          writeJSON(["status": "denied", "raw": status.rawValue], "report.json")
          FileManager.default.createFile(atPath: outDir.appendingPathComponent("DONE").path, contents: nil)
        }
        DispatchQueue.main.async { NSApp.terminate(nil) }
      }
    }
  }
}

let app = NSApplication.shared
let delegate = Delegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
