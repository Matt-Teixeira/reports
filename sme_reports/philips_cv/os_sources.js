// The reviewed Windows event sources of the Philips CV log (hhm_rpp_philips
// insight/philips_cv/labels_reviewed.js OS_SOURCES, codes plan §5): the closed
// vocabulary of os:<source> error / warning dims; the writer maps any other
// source to os:other. A checked-in copy (the reports repo does not require
// the Philips repo); test/model.test.js checks it equals the writer list when
// that checkout is present. Review CV6B P2-1.
const OS_SOURCES = Object.freeze([
  "sshd",
  "Service Control Manager",
  "MSSQL$SQLEXPRESS",
  "McAfee Solidifier",
  "Windows Error Reporting",
  "NI Configuration Manager",
  "CAHost",
  "VPC HostAgent",
  "EventLog",
  "LogAuditService",
  "OpenSSHServer",
  "niZeroconfService",
  "XDDS",
  "MSMQ",
  "MSMQTriggers",
  "TlntSvr",
  "MSDTC",
  "Philips.PmsIxr.Misc.Private.PdsAd.PdsAdapterService",
  "Software Protection Platform Service",
  "USER32",
  "VNC Server",
  "EMET",
  "AUAService",
  "WinMgmt",
  "Wlclntfy",
  "Microsoft-Windows-User Profiles Service",
  "Microsoft-Windows-LoadPerf",
  "Winlogon",
  "EventSystem",
  "WAS-LA",
  "CentralLoggingService",
  "NAUpdate",
  "LocalLoggingService",
  "ESENT",
  "SCardSvr",
  "Windows Search Service",
  "LoadPerf",
  "Graphical UI",
  "Userenv",
  "LabVIEW",
  "DrWatson",
  "Image Detector",
  ".NET Runtime",
  "X-Ray Generator",
  "Application Error",
  "FusionDb"
]);
const OS_DIMS = new Set(["os:other", ...OS_SOURCES.map((x) => `os:${x}`)]);

module.exports = { OS_SOURCES, OS_DIMS };
