/* AI NATION RE LAB — Scrappy's Field Journal R0: SYNTHETIC demonstration fixtures.
 *
 * Everything in this file is SYNTHETIC sample data for the standalone demo. No real
 * device (IgniteNet/Peraso CPE, Bunker Hill 62284 monitor) was inspected, measured,
 * photographed or dumped; no real firmware, serial, MAC or photograph exists here.
 * Evidence IDs are synthetic placeholders whose "states" simulate the backend shape
 * (evidence_id/state/claim) so the journal's truth rules can be demonstrated. */
(function (root) {
  'use strict';

  var SYNTHETIC = {
    banner: 'SYNTHETIC DEMONSTRATION — sample investigations only. No example finding below ' +
            'has actually been observed on any real device.',

    cases: [
      {
        case_id: 'SYN-IGNITENET-PERASO-60GHZ',
        case_label: 'IgniteNet / Peraso 60 GHz CPE — SYNTHETIC',
        objective: 'Understand the boot path and firmware storage of a synthetic 60 GHz CPE ' +
                   'well enough to plan a safe UART investigation (sample scenario).'
      },
      {
        case_id: 'SYN-BUNKERHILL-62284',
        case_label: 'Bunker Hill 62284 Monitor — SYNTHETIC',
        objective: 'Identify the main SoC and the firmware-storage candidate on a synthetic ' +
                   'security-monitor board, and form testable camera-interface hypotheses ' +
                   '(sample scenario).'
      }
    ],

    /* synthetic case evidence, keyed by case_id */
    evidence: {
      'SYN-IGNITENET-PERASO-60GHZ': [
        { evidence_id: 'SYN-EV-011', state: 'OBSERVED', claim: 'Synthetic photo: unpopulated 4-pin header near the SoC, labeled J4 (simulated operator photo, not a real device).' },
        { evidence_id: 'SYN-EV-012', state: 'OBSERVED', claim: 'Synthetic multimeter log: J4 pin 2 reads 3.29 V at boot (simulated reading).' },
        { evidence_id: 'SYN-EV-013', state: 'DERIVED', claim: 'Synthetic boot log excerpt: U-Boot 2013.07-style banner, console=ttyS0,115200 (simulated capture).' },
        { evidence_id: 'SYN-EV-014', state: 'INFERRED', claim: 'Synthetic binwalk-style hit: squashfs magic at offset 0x9E0000 in the sample image (inference, not confirmed).' }
      ],
      'SYN-BUNKERHILL-62284': [
        { evidence_id: 'SYN-EV-021', state: 'OBSERVED', claim: 'Synthetic board photo: 208-pin QFP marked "MST703-LF" near the VGA connector (simulated photo).' },
        { evidence_id: 'SYN-EV-022', state: 'INFERRED', claim: 'Synthetic inspection: SOIC-8 package near MST703-LF is a candidate firmware flash (inference, not read).' },
        { evidence_id: 'SYN-EV-023', state: 'OBSERVED', claim: 'Synthetic camera module cable: 24-pin FPC header CN3, unpopulated in this sample (simulated photo).' }
      ]
    },

    /* seed journal entries + lessons, created through the real store API on first demo run */
    seed: {
      'SYN-IGNITENET-PERASO-60GHZ': {
        next_experiment: 'With power off, ring J4 pins to board ground and identify TX/RX, then capture boot at 115200 8N1 (synthetic suggestion — requires human approval).',
        lessons: [
          { domain: 'UART bring-up (synthetic)', cue: 'Guessing baud rates yields garbage on the capture', lesson: 'Identify TX/RX and ground first (continuity), then capture boot at the console baud suggested by the boot banner instead of brute-forcing rates.', outcome: 'useful', confidence: 'medium', uncertainty: 'based on a single synthetic device; other units may differ', provenance: 'operator-note' }
        ],
        entries: [
        { section: 'confirmed_findings', kind: 'backend-verified', text: 'A 4-pin unpopulated header (J4) sits near the SoC and is the suspected UART header.', evidence_refs: [{ evidence_id: 'SYN-EV-011', note: 'synthetic photo of J4' }] },
        { section: 'confirmed_findings', kind: 'backend-verified', text: 'J4 pin 2 carries ~3.3 V at boot, consistent with a UART TX or power pin (synthetic measurement).', evidence_refs: [{ evidence_id: 'SYN-EV-012', note: 'synthetic voltage log' }] },
        { section: 'operator_notes', kind: 'operator-note', text: 'Operator log: the case shell opens with 4 T10 screws; one is under the warranty sticker. (synthetic note, unverified)' },
        { section: 'hypotheses', kind: 'hypothesis', text: 'H1: console is on J4 at 115200 8N1; the synthetic boot banner already suggests ttyS0.' },
        { section: 'hypotheses', kind: 'hypothesis', text: 'H2: the squashfs at 0x9E0000 is the root filesystem (unproven — magic hit only).' },
        { section: 'attempts_failures', kind: 'failed-attempt', text: 'Guessing the UART baud by trial (9600/57600/115200) produced only garbage on the synthetic capture.', attempt: { goal: 'Identify UART baud rate', approach: 'Cycle common baud rates on J4 pins 2-3', outcome: 'Garbage characters at every rate (simulated)', suspected_reason: 'Maybe probed the wrong pin, or the port is disabled in this boot (uncertain)', repeat: 'maybe' } },
        { section: 'open_questions', kind: 'open-question', text: 'Which J4 pin is TX vs RX vs GND? Needs a continuity check against a known ground (synthetic question).' }
        ]
      },
      'SYN-BUNKERHILL-62284': {
        next_experiment: 'De-solder or lift the SOIC-8 candidate and read it out-of-circuit to resolve the all-0xFF ambiguity (synthetic suggestion — requires human approval).',
        lessons: [
          { domain: 'SPI flash dumping (synthetic)', cue: 'An in-circuit flash read returns all-0xFF', lesson: 'Do not trust an all-0xFF in-circuit read: repeat out-of-circuit (or with the MCU held in reset) before concluding the chip is blank or protected.', outcome: 'useful', confidence: 'high', uncertainty: 'simulated observation only', provenance: 'operator-note', review_status: 'operator-approved', reviewed_by: 'synthetic demo operator' }
        ],
        entries: [
        { section: 'confirmed_findings', kind: 'backend-verified', text: 'The main display SoC is marked MST703-LF (synthetic photo inspection).', evidence_refs: [{ evidence_id: 'SYN-EV-021', note: 'synthetic board photo' }] },
        { section: 'confirmed_findings', kind: 'backend-verified', text: 'A 24-pin FPC header (CN3) is present and unpopulated in the sample; it is a camera-interface candidate (synthetic).', evidence_refs: [{ evidence_id: 'SYN-EV-023', note: 'synthetic header photo' }] },
        { section: 'operator_notes', kind: 'operator-note', text: 'Operator note: MST703-LF appears to be a MSTi LCD-controller class part per synthetic web research notes (unverified memory).' },
        { section: 'hypotheses', kind: 'hypothesis', text: 'H1: the SOIC-8 near the SoC is a SPI NOR firmware flash holding the monitor OSD firmware.' },
        { section: 'hypotheses', kind: 'hypothesis', text: 'H2: CN3 carries a parallel camera bus; pinout unknown (unproven).' },
        { section: 'attempts_failures', kind: 'failed-attempt', text: 'Reading the SOIC-8 in-circuit with a synthetic flash reader returned all 0xFF (simulated).', attempt: { goal: 'Dump the candidate firmware flash', approach: 'SOIC-8 clip read attempt in-circuit (simulated)', outcome: 'All-0xFF dump', suspected_reason: 'Chip may be write-protected/held in reset, or it is not actually flash (uncertain)', repeat: 'yes' } },
        { section: 'open_questions', kind: 'open-question', text: 'Is the all-0xFF read a real chip response or a clip-contact problem? Repeat out-of-circuit before concluding (synthetic).' }
        ]
      }
    }
  };

  root.SCRAPPY_JOURNAL_SYNTHETIC = SYNTHETIC;
})(typeof window !== 'undefined' ? window : globalThis);
