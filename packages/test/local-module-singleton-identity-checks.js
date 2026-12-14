// T-064 (mini task 9): the per-peripheral singleton getters must return handles
// that share one `body_` per selector, both when called twice in the same
// translation unit and when two local modules call them. On AVR the `static`
// local lives in the inline header function (one instance per program); on
// STM32-LL the header only declares the getter and the definition with the
// `static` local is emitted once in the core translation unit. The generated
// project is also compiled on the host with a two-module driver so the shared
// state is observed across the module translation units, not just in text.
import { execFile, execFileSync } from "node:child_process";
import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { BUILD_DIRECTORY_NAME, UTF8 } from "embedito95-core";
import {
	BUILD_COMMAND,
	CLI_PATH,
	LOCAL_MODULE_SINGLETON_IDENTITY_TEMP_DIRECTORY_PREFIX,
	NODE_EXECUTABLE,
} from "./constants.js";
import { createProject } from "./project-setup.js";
import { expectEqual } from "./reporting.js";
import {
	COMPILER,
	CPP_STANDARD_ARGUMENT,
	FRAME_POINTER_ARGUMENT,
	INCLUDE_ARGUMENT,
	OUTPUT_ARGUMENT,
	REPOSITORY_ROOT,
	SANITIZER_ARGUMENTS,
} from "./runner-harness.js";

const AVR_PLATFORM = "arduino-nano";
const STM32_PLATFORM = "stm32-bluepill";
const ENTRY_FILE_NAME = "main.e95";
const MODULE_A_FILE_NAME = "module_a.e95";
const MODULE_B_FILE_NAME = "module_b.e95";
const MODULE_A_NAMESPACE = "mod_module_a";
const MODULE_B_NAMESPACE = "mod_module_b";
const HOST_INCLUDE_DIRECTORY = join(
	REPOSITORY_ROOT,
	"packages",
	"test",
	"runtime-tests",
	"host",
);
const HOST_WARNING_ARGUMENTS = [
	"-Wall",
	"-Wextra",
	"-Werror",
	"-Wno-unused-const-variable",
];
const MODULE_A_SOURCE = [
	"import { Serial, getSerial } from '@embedito95/serial'",
	"import { SPI, SpiBitOrder, SpiClockMode, getSPI } from '@embedito95/spi'",
	"import { I2C, getI2C } from '@embedito95/i2c'",
	"",
	"export const setSerialTimeout = () => {",
	"  getSerial(Serial.1).setReadTimeout(4321)",
	"}",
	"",
	"export const beginSpiTransactions = () => {",
	"  getSPI(SPI.1).beginTransaction(8, SpiClockMode.MODE_1, SpiBitOrder.LSB_FIRST)",
	"  getSPI(SPI.1).beginTransaction(16, SpiClockMode.MODE_2, SpiBitOrder.MSB_FIRST)",
	"}",
	"",
	"export const beginI2CWrite = () => {",
	"  getI2C(I2C.1).beginWrite(32)",
	"  getI2C(I2C.1).sendByte(66)",
	"}",
].join("\n");
const MODULE_B_SOURCE = [
	"import { Serial, getSerial } from '@embedito95/serial'",
	"import { SPI, SpiBitOrder, SpiClockMode, getSPI } from '@embedito95/spi'",
	"import { I2C, getI2C } from '@embedito95/i2c'",
	"",
	"export const readSerialTimeout = (): u32 => {",
	"  return getSerial(Serial.1).getReadTimeout()",
	"}",
	"",
	"export const beginThirdSpiTransaction = () => {",
	"  getSPI(SPI.1).beginTransaction(128, SpiClockMode.MODE_3, SpiBitOrder.LSB_FIRST)",
	"}",
	"",
	"export const finishI2CWrite = () => {",
	"  getI2C(I2C.1).endWrite()",
	"}",
].join("\n");
const ENTRY_SOURCE = [
	"import { setSerialTimeout, beginSpiTransactions, beginI2CWrite } from './module_a'",
	"import { readSerialTimeout, beginThirdSpiTransaction, finishI2CWrite } from './module_b'",
	"",
	"const setup = () => {",
	"  setSerialTimeout()",
	"  beginSpiTransactions()",
	"  beginI2CWrite()",
	"  readSerialTimeout()",
	"  beginThirdSpiTransaction()",
	"  finishI2CWrite()",
	"}",
	"",
	"const main = () => {",
	"  setup()",
	"}",
	"",
	"main()",
].join("\n");
const AVR_INLINE_GET_SERIAL = "inline SerialPort getSerial(Serial selector) {";
const AVR_INLINE_GET_SPI = "inline SpiBus getSPI(SPI selector) {";
const AVR_INLINE_GET_I2C = "inline I2CBus getI2C(I2C selector) {";
const AVR_STATIC_SERIAL = "static SerialPort port(::Serial);";
const AVR_STATIC_SPI = "static SpiBus bus(::SPI);";
const AVR_STATIC_I2C = "static I2CBus bus(Wire, A4, A5);";
const STM32_SERIAL_DECLARATION = "SerialPort getSerial(Serial selector);";
const STM32_SPI_DECLARATION = "SpiBus getSPI(SPI selector);";
const STM32_I2C_DECLARATION = "I2CBus getI2C(I2C selector);";
const STM32_SERIAL_DEFINITION = "SerialPort getSerial(Serial selector) {";
const STM32_SPI_DEFINITION = "SpiBus getSPI(SPI selector) {";
const STM32_I2C_DEFINITION = "I2CBus getI2C(I2C selector) {";
const STM32_STATIC_SERIAL = "static SerialPort port(USART1);";
const STM32_STATIC_SPI =
	"static SpiBus bus(SPI1, core_gpio::Pin::PIN_A5, core_gpio::Pin::PIN_A7, core_gpio::Pin::PIN_A6);";
const STM32_STATIC_I2C =
	"static I2CBus bus(I2C1, core_gpio::Pin::PIN_B7, core_gpio::Pin::PIN_B6);";
const GET_SERIAL_CALL = "core_serial::getSerial(core_serial::Serial::SERIAL_1)";
const GET_SPI_CALL = "core_spi::getSPI(core_spi::SPI::SPI_1)";
const GET_I2C_CALL = "core_i2c::getI2C(core_i2c::I2C::I2C_1)";
const AVR_COMPAT_HEADER_SOURCE = [
	"#include <Arduino.h>",
	"#include <SPI.h>",
	"#include <Wire.h>",
	"",
	"extern HardwareSerial Serial;",
	"extern SPIClass SPI;",
].join("\n");
const AVR_DRIVER_SOURCE = [
	"#include <Arduino.h>",
	"#include <SPI.h>",
	"#include <Wire.h>",
	"#include <stdio.h>",
	'#include "mod_module_a.h"',
	'#include "mod_module_b.h"',
	"",
	"HardwareSerial Serial;",
	"SPIClass SPI;",
	"",
	"int main() {",
	"  mod_module_a::setSerialTimeout();",
	"  const bool serialShared = mod_module_b::readSerialTimeout() == 4321;",
	"  SPI = SPIClass();",
	"  mod_module_a::beginSpiTransactions();",
	"  const u8 expectedDivider = SPI.clockDivider;",
	"  const u8 expectedMode = SPI.dataMode;",
	"  const u8 expectedBitOrder = SPI.bitOrder;",
	"  mod_module_b::beginThirdSpiTransaction();",
	"  const bool spiShared =",
	"    expectedDivider == SPI_CLOCK_DIV16 &&",
	"    expectedMode == SPI_MODE2 &&",
	"    expectedBitOrder == MSBFIRST &&",
	"    SPI.clockDivider == expectedDivider &&",
	"    SPI.dataMode == expectedMode &&",
	"    SPI.bitOrder == expectedBitOrder;",
	"  Wire.reset();",
	"  mod_module_a::beginI2CWrite();",
	"  mod_module_b::finishI2CWrite();",
	"  const bool i2cShared = Wire.transmissionCount == 1;",
	"  if (!serialShared || !spiShared || !i2cShared) {",
	'    printf("serial=%d spi=%d i2c=%d\\n", serialShared, spiShared, i2cShared);',
	"    return 1;",
	"  }",
	"  return 0;",
	"}",
].join("\n");
const STM32_DRIVER_SOURCE = [
	'#include "modules/module_a/mod_module_a.h"',
	'#include "modules/module_b/mod_module_b.h"',
	"#include <stdio.h>",
	"",
	"namespace core_gpio {",
	"",
	"const _e95_PinInfo _e95_PINS[36] = {};",
	"",
	"void _e95_setPinAlternate(Pin pin) {",
	"  (void)pin;",
	"}",
	"",
	"void setMode(Pin pin, PinMode mode) {",
	"  (void)pin;",
	"  (void)mode;",
	"}",
	"",
	"} // namespace core_gpio",
	"",
	"int main() {",
	"  mod_module_a::setSerialTimeout();",
	"  const bool serialShared = mod_module_b::readSerialTimeout() == 4321;",
	"  e95Spi1Registers = SPI_TypeDef();",
	"  mod_module_a::beginSpiTransactions();",
	"  const uint32_t expectedControlRegister = SPI1->CR1;",
	"  mod_module_b::beginThirdSpiTransaction();",
	"  const bool spiShared = SPI1->CR1 == expectedControlRegister;",
	"  e95I2c1Registers = I2C_TypeDef();",
	"  e95I2c2Registers = I2C_TypeDef();",
	"  e95I2cNackPhase = E95_I2C_NACK_NONE;",
	"  e95I2cPhase = E95_I2C_PHASE_IDLE;",
	"  e95I2cStartCount = 0;",
	"  e95I2cStopCount = 0;",
	"  mod_module_a::beginI2CWrite();",
	"  mod_module_b::finishI2CWrite();",
	"  const bool i2cShared =",
	"    e95I2cStartCount == 1 && e95I2cStopCount == 1;",
	"  if (!serialShared || !spiShared || !i2cShared) {",
	'    printf("serial=%d spi=%d i2c=%d\\n", serialShared, spiShared, i2cShared);',
	"    return 1;",
	"  }",
	"  return 0;",
	"}",
].join("\n");
const STM32_TYPE_ALIAS = "using i32 = int32_t;";
const STM32_HOST_TYPE_ALIAS = "using i32 = long;";
const runProcess = promisify(execFile);

const writeProjectSources = (projectDirectory) => {
	writeFileSync(
		join(projectDirectory, MODULE_A_FILE_NAME),
		MODULE_A_SOURCE,
		UTF8,
	);
	writeFileSync(
		join(projectDirectory, MODULE_B_FILE_NAME),
		MODULE_B_SOURCE,
		UTF8,
	);
	writeFileSync(join(projectDirectory, ENTRY_FILE_NAME), ENTRY_SOURCE, UTF8);
};

const buildProject = async (projectDirectory) => {
	await runProcess(NODE_EXECUTABLE, [CLI_PATH, BUILD_COMMAND], {
		cwd: projectDirectory,
		env: { ...process.env, INIT_CWD: projectDirectory },
		encoding: UTF8,
	});
};

const listFiles = (directory) => {
	return readdirSync(directory).flatMap((name) => {
		const path = join(directory, name);
		if (statSync(path).isDirectory()) {
			return listFiles(path);
		}
		return [path];
	});
};

const collectBuildText = (projectDirectory, platform) => {
	const buildDirectory = join(projectDirectory, BUILD_DIRECTORY_NAME, platform);
	const extensions = [".h", ".cpp", ".ino"];
	return listFiles(buildDirectory)
		.filter((path) => {
			return extensions.some((extension) => {
				return path.endsWith(extension);
			});
		})
		.map((path) => {
			return readFileSync(path, UTF8);
		})
		.join("\n");
};

const readBuildFile = (projectDirectory, platform, ...segments) => {
	return readFileSync(
		join(projectDirectory, BUILD_DIRECTORY_NAME, platform, ...segments),
		UTF8,
	);
};

const countOccurrences = (text, needle) => {
	return text.split(needle).length - 1;
};

const checkModuleCalls = (projectDirectory, platform) => {
	const moduleASource = readBuildFile(
		projectDirectory,
		platform,
		"modules",
		"module_a",
		`${MODULE_A_NAMESPACE}.cpp`,
	);
	const moduleBSource = readBuildFile(
		projectDirectory,
		platform,
		"modules",
		"module_b",
		`${MODULE_B_NAMESPACE}.cpp`,
	);
	const expectations = [];
	for (const [label, needle] of [
		["module_a calls getSerial", GET_SERIAL_CALL],
		["module_a calls getSPI", GET_SPI_CALL],
		["module_a calls getI2C", GET_I2C_CALL],
	]) {
		expectations.push(
			expectEqual(`${platform} ${label}`, moduleASource.includes(needle), true),
		);
	}
	for (const [label, needle] of [
		["module_b calls getSerial", GET_SERIAL_CALL],
		["module_b calls getSPI", GET_SPI_CALL],
		["module_b calls getI2C", GET_I2C_CALL],
	]) {
		expectations.push(
			expectEqual(`${platform} ${label}`, moduleBSource.includes(needle), true),
		);
	}
	expectations.push(
		expectEqual(
			`${platform} modules do not emit their own serial body`,
			(moduleASource + moduleBSource).includes("static SerialPort"),
			false,
		),
		expectEqual(
			`${platform} modules do not emit their own SPI body`,
			(moduleASource + moduleBSource).includes("static SpiBus"),
			false,
		),
		expectEqual(
			`${platform} modules do not emit their own I2C body`,
			(moduleASource + moduleBSource).includes("static I2CBus"),
			false,
		),
	);
	return expectations;
};

const checkAvrSingletonDefinitions = (projectDirectory) => {
	const buildText = collectBuildText(projectDirectory, AVR_PLATFORM);
	const serialHeader = readBuildFile(
		projectDirectory,
		AVR_PLATFORM,
		"core",
		"serial",
		"core_serial.h",
	);
	const spiHeader = readBuildFile(
		projectDirectory,
		AVR_PLATFORM,
		"core",
		"spi",
		"core_spi.h",
	);
	const i2cHeader = readBuildFile(
		projectDirectory,
		AVR_PLATFORM,
		"core",
		"i2c",
		"core_i2c.h",
	);
	return [
		expectEqual(
			"AVR serial header defines an inline getter",
			serialHeader.includes(AVR_INLINE_GET_SERIAL),
			true,
		),
		expectEqual(
			"AVR serial singleton has one static body across the project",
			countOccurrences(buildText, AVR_STATIC_SERIAL),
			1,
		),
		expectEqual(
			"AVR SPI header defines an inline getter",
			spiHeader.includes(AVR_INLINE_GET_SPI),
			true,
		),
		expectEqual(
			"AVR SPI singleton has one static body across the project",
			countOccurrences(buildText, AVR_STATIC_SPI),
			1,
		),
		expectEqual(
			"AVR I2C header defines an inline getter",
			i2cHeader.includes(AVR_INLINE_GET_I2C),
			true,
		),
		expectEqual(
			"AVR I2C singleton has one static body across the project",
			countOccurrences(buildText, AVR_STATIC_I2C),
			1,
		),
	];
};

const checkStm32SingletonDefinitions = (projectDirectory) => {
	const buildText = collectBuildText(projectDirectory, STM32_PLATFORM);
	const serialHeader = readBuildFile(
		projectDirectory,
		STM32_PLATFORM,
		"core",
		"serial",
		"core_serial.h",
	);
	const spiHeader = readBuildFile(
		projectDirectory,
		STM32_PLATFORM,
		"core",
		"spi",
		"core_spi.h",
	);
	const i2cHeader = readBuildFile(
		projectDirectory,
		STM32_PLATFORM,
		"core",
		"i2c",
		"core_i2c.h",
	);
	return [
		expectEqual(
			"STM32 serial header declares the getter",
			serialHeader.includes(STM32_SERIAL_DECLARATION),
			true,
		),
		expectEqual(
			"STM32 serial header has no static body",
			serialHeader.includes("static SerialPort"),
			false,
		),
		expectEqual(
			"STM32 serial getter is defined once in a source file",
			countOccurrences(buildText, STM32_SERIAL_DEFINITION),
			1,
		),
		expectEqual(
			"STM32 serial singleton has one static body across the project",
			countOccurrences(buildText, STM32_STATIC_SERIAL),
			1,
		),
		expectEqual(
			"STM32 SPI header declares the getter",
			spiHeader.includes(STM32_SPI_DECLARATION),
			true,
		),
		expectEqual(
			"STM32 SPI header has no static body",
			spiHeader.includes("static SpiBus"),
			false,
		),
		expectEqual(
			"STM32 SPI getter is defined once in a source file",
			countOccurrences(buildText, STM32_SPI_DEFINITION),
			1,
		),
		expectEqual(
			"STM32 SPI singleton has one static body across the project",
			countOccurrences(buildText, STM32_STATIC_SPI),
			1,
		),
		expectEqual(
			"STM32 I2C header declares the getter",
			i2cHeader.includes(STM32_I2C_DECLARATION),
			true,
		),
		expectEqual(
			"STM32 I2C header has no static body",
			i2cHeader.includes("static I2CBus"),
			false,
		),
		expectEqual(
			"STM32 I2C getter is defined once in a source file",
			countOccurrences(buildText, STM32_I2C_DEFINITION),
			1,
		),
		expectEqual(
			"STM32 I2C singleton has one static body across the project",
			countOccurrences(buildText, STM32_STATIC_I2C),
			1,
		),
	];
};

const buildCompilerArguments = ({ includeDirectories, sources, binary }) => {
	const includeArguments = includeDirectories.flatMap((directory) => {
		return [INCLUDE_ARGUMENT, directory];
	});
	return [
		CPP_STANDARD_ARGUMENT,
		...HOST_WARNING_ARGUMENTS,
		SANITIZER_ARGUMENTS,
		FRAME_POINTER_ARGUMENT,
		INCLUDE_ARGUMENT,
		REPOSITORY_ROOT,
		...includeArguments,
		...sources,
		OUTPUT_ARGUMENT,
		binary,
	];
};

const runHostProgram = (compilerArguments, binary) => {
	try {
		execFileSync(COMPILER, compilerArguments, {
			cwd: REPOSITORY_ROOT,
			encoding: UTF8,
			stdio: "pipe",
		});
		execFileSync(binary, [], {
			cwd: REPOSITORY_ROOT,
			encoding: UTF8,
			stdio: "pipe",
		});
		return "";
	} catch (error) {
		const output = [error.stdout, error.stderr]
			.filter((value) => {
				return Boolean(value);
			})
			.map((value) => {
				return String(value).trim();
			})
			.filter((value) => {
				return value.length > 0;
			})
			.join("\n");
		return output.length > 0 ? output : String(error.message).trim();
	}
};

const runAvrCrossModuleScenario = (projectDirectory, temporaryDirectory) => {
	const buildDirectory = join(
		projectDirectory,
		BUILD_DIRECTORY_NAME,
		AVR_PLATFORM,
	);
	const moduleADirectory = join(buildDirectory, "modules", "module_a");
	const moduleBDirectory = join(buildDirectory, "modules", "module_b");
	const compatHeaderPath = join(temporaryDirectory, "avr_singleton_compat.h");
	const driverPath = join(temporaryDirectory, "avr_singleton_driver.cpp");
	const binary = join(temporaryDirectory, "avr_singleton_driver.bin");
	writeFileSync(compatHeaderPath, AVR_COMPAT_HEADER_SOURCE, UTF8);
	writeFileSync(driverPath, AVR_DRIVER_SOURCE, UTF8);
	const includeDirectories = [
		join(buildDirectory, "core", "serial"),
		join(buildDirectory, "core", "spi"),
		join(buildDirectory, "core", "i2c"),
		moduleADirectory,
		moduleBDirectory,
		HOST_INCLUDE_DIRECTORY,
	];
	const compilerArguments = [
		...buildCompilerArguments({
			includeDirectories,
			sources: [
				join(moduleADirectory, `${MODULE_A_NAMESPACE}.cpp`),
				join(moduleBDirectory, `${MODULE_B_NAMESPACE}.cpp`),
				join(buildDirectory, "core", "serial", "core_serial.cpp"),
				join(buildDirectory, "core", "i2c", "core_i2c.cpp"),
				driverPath,
			],
			binary,
		}),
		"-include",
		compatHeaderPath,
	];
	return runHostProgram(compilerArguments, binary);
};

const adaptStm32HostTypeAliases = (projectDirectory) => {
	const typeHeaderPath = join(
		projectDirectory,
		BUILD_DIRECTORY_NAME,
		STM32_PLATFORM,
		"core",
		"type",
		"core_type.h",
	);
	const typeHeader = readFileSync(typeHeaderPath, UTF8);
	if (!typeHeader.includes(STM32_TYPE_ALIAS)) {
		return;
	}
	writeFileSync(
		typeHeaderPath,
		typeHeader.replace(STM32_TYPE_ALIAS, STM32_HOST_TYPE_ALIAS),
		UTF8,
	);
};

const runStm32CrossModuleScenario = (projectDirectory, temporaryDirectory) => {
	adaptStm32HostTypeAliases(projectDirectory);
	const buildDirectory = join(
		projectDirectory,
		BUILD_DIRECTORY_NAME,
		STM32_PLATFORM,
	);
	const driverPath = join(temporaryDirectory, "stm32_singleton_driver.cpp");
	const binary = join(temporaryDirectory, "stm32_singleton_driver.bin");
	writeFileSync(driverPath, STM32_DRIVER_SOURCE, UTF8);
	const includeDirectories = [
		join(buildDirectory, "core", "type"),
		buildDirectory,
		HOST_INCLUDE_DIRECTORY,
	];
	const compilerArguments = buildCompilerArguments({
		includeDirectories,
		sources: [
			join(buildDirectory, "modules", "module_a", `${MODULE_A_NAMESPACE}.cpp`),
			join(buildDirectory, "modules", "module_b", `${MODULE_B_NAMESPACE}.cpp`),
			join(buildDirectory, "core", "serial", "core_serial.cpp"),
			join(buildDirectory, "core", "spi", "core_spi.cpp"),
			join(buildDirectory, "core", "i2c", "core_i2c.cpp"),
			join(buildDirectory, "core", "time", "core_time.cpp"),
			join(buildDirectory, "core", "type", "core_string.cpp"),
			join(buildDirectory, "core", "type", "core_int128.cpp"),
			driverPath,
		],
		binary,
	});
	return runHostProgram(compilerArguments, binary);
};

const buildPlatformChecks = async (temporaryDirectory, platform) => {
	const projectDirectory = await createProject(temporaryDirectory, platform);
	writeProjectSources(projectDirectory);
	await buildProject(projectDirectory);
	const definitionChecks =
		platform === AVR_PLATFORM
			? checkAvrSingletonDefinitions(projectDirectory)
			: checkStm32SingletonDefinitions(projectDirectory);
	const crossModuleFailure =
		platform === AVR_PLATFORM
			? runAvrCrossModuleScenario(projectDirectory, temporaryDirectory)
			: runStm32CrossModuleScenario(projectDirectory, temporaryDirectory);
	return [
		...checkModuleCalls(projectDirectory, platform),
		...definitionChecks,
		expectEqual(
			`${platform} two modules share the serial, SPI and I2C singleton bodies`,
			crossModuleFailure,
			"",
		),
	];
};

export const runLocalModuleSingletonIdentityChecks = async () => {
	const temporaryDirectory = mkdtempSync(
		join(tmpdir(), LOCAL_MODULE_SINGLETON_IDENTITY_TEMP_DIRECTORY_PREFIX),
	);
	const avrRoot = join(temporaryDirectory, "avr");
	const stm32Root = join(temporaryDirectory, "stm32");
	try {
		return [
			...(await buildPlatformChecks(avrRoot, AVR_PLATFORM)),
			...(await buildPlatformChecks(stm32Root, STM32_PLATFORM)),
		];
	} finally {
		rmSync(temporaryDirectory, { recursive: true, force: true });
	}
};
