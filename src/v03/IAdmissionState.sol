// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

interface IAdmissionStateErrors {
    error UsesDisabled();
    error StaleValidityRoot();
    error InvalidArchiveRoot();
}

interface IAdmissionStateReader {
    /// @notice Checks current policy and canonical roots at execution and returns the bound policy tag.
    function validateAdmissionRoots(uint256 recordRoot, uint256 validityRoot) external view returns (uint256);
}

interface IAdmissionState is IAdmissionStateReader, IAdmissionStateErrors {
    function usesEnabled() external view returns (bool);
    function policyTag() external view returns (uint256);
    function currentValidityRoot() external view returns (uint256);
    function isRecentRecordRoot(uint256 root) external view returns (bool);
}
